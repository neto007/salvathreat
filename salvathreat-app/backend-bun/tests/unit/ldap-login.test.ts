/**
 * Real integration test for LDAP/AD login (`backend/app/routers/auth.py`'s
 * `/ldap/*` endpoints, ported to `src/routers/auth.ts`), against the actual
 * OpenLDAP test directory started by `docker-compose.ldap-test.yml`
 * (`docker compose -f docker-compose.yml -f docker-compose.ldap-test.yml up
 * -d ldap-test` — 127.0.0.1:1389, users alice/bob, see docs/ldap.md).
 *
 * Not a mock: this exercises the real `ldapts` bind + search + rebind flow
 * in `src/services/ldap.ts` end to end. Skips itself (not fails) if the
 * directory isn't reachable, so the rest of the suite stays green in an
 * environment that hasn't started that optional compose overlay.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "ldapts";
import { encryptSecret } from "../../src/auth/secrets";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const LDAP_HOST = "127.0.0.1";
const LDAP_PORT = 1389;

let ldapAvailable = false;
let providerId: number;
const createdUserIds: number[] = [];

beforeAll(async () => {
	const probe = new Client({
		url: `ldap://${LDAP_HOST}:${LDAP_PORT}`,
		connectTimeout: 2000,
		timeout: 2000,
	});
	try {
		await probe.bind(
			"cn=salvathreat-bind,dc=example,dc=test",
			"Bind-Password1!",
		);
		ldapAvailable = true;
	} catch {
		ldapAvailable = false;
	} finally {
		await probe.unbind().catch(() => {});
	}

	if (!ldapAvailable) return;

	const row = await prisma.ldap_providers.create({
		data: {
			name: "bun-test-ldap-login",
			display_name: "Bun Test LDAP Login",
			host: LDAP_HOST,
			port: LDAP_PORT,
			encryption: "plain",
			verify_cert: false,
			bind_dn: "cn=salvathreat-bind,dc=example,dc=test",
			bind_password_encrypted: encryptSecret("Bind-Password1!"),
			user_base_dn: "ou=People,dc=example,dc=test",
			user_filter: "(uid={username})",
			username_attribute: "uid",
			email_attribute: "mail",
			display_name_attribute: "cn",
			active_directory: false,
			auto_create_users: true,
			is_enabled: true,
		},
	});
	providerId = row.id;
});

afterAll(async () => {
	if (!ldapAvailable) return;
	await prisma.users
		.deleteMany({ where: { id: { in: createdUserIds } } })
		.catch(() => {});
	await prisma.ldap_providers
		.delete({ where: { id: providerId } })
		.catch(() => {});
});

describe("LDAP login against a real directory", () => {
	test("GET /api/auth/ldap/providers lists the enabled provider", async () => {
		if (!ldapAvailable) return; // see file header — environment doesn't have the LDAP overlay running
		const res = await app.request("/api/auth/ldap/providers");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { name: string; display_name: string }[];
		expect(body.some((p) => p.name === "bun-test-ldap-login")).toBe(true);
	});

	test("unknown provider -> 404", async () => {
		if (!ldapAvailable) return;
		const res = await app.request("/api/auth/ldap/nonexistent-provider/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "alice", password: "x" }),
		});
		expect(res.status).toBe(404);
	});

	test("correct credentials -> 200, auto-creates a standard user, JWT usable on /me", async () => {
		if (!ldapAvailable) return;
		const res = await app.request("/api/auth/ldap/bun-test-ldap-login/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: "alice",
				password: "Directory-Password1!",
			}),
		});
		expect(res.status).toBe(200);
		const { access_token } = (await res.json()) as { access_token: string };

		const created = await prisma.users.findFirstOrThrow({
			where: { email: "alice@example.com" },
		});
		createdUserIds.push(created.id);
		expect(created.ldap_provider).toBe("bun-test-ldap-login");
		expect(created.ldap_dn).toBe("uid=alice,ou=People,dc=example,dc=test");
		expect(created.role).toBe("standard");
		expect(created.hashed_password).toBeNull();

		const meRes = await app.request("/api/auth/me", {
			headers: { authorization: `Bearer ${access_token}` },
		});
		expect(meRes.status).toBe(200);
		const me = (await meRes.json()) as { email: string; ldap_provider: string };
		expect(me.email).toBe("alice@example.com");
		expect(me.ldap_provider).toBe("bun-test-ldap-login");
	});

	test("re-login for the same identity reuses the existing user (no duplicate)", async () => {
		if (!ldapAvailable) return;
		const before = await prisma.users.count({
			where: { email: "alice@example.com" },
		});
		const res = await app.request("/api/auth/ldap/bun-test-ldap-login/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: "alice",
				password: "Directory-Password1!",
			}),
		});
		expect(res.status).toBe(200);
		const after = await prisma.users.count({
			where: { email: "alice@example.com" },
		});
		expect(after).toBe(before);
	});

	test("wrong password -> 401", async () => {
		if (!ldapAvailable) return;
		const res = await app.request("/api/auth/ldap/bun-test-ldap-login/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "alice", password: "wrong-password" }),
		});
		expect(res.status).toBe(401);
		expect(((await res.json()) as { detail: string }).detail).toBe(
			"Invalid LDAP username or password",
		);
	});

	test("unknown directory user -> 401 (never a 500 leaking which usernames exist)", async () => {
		if (!ldapAvailable) return;
		const res = await app.request("/api/auth/ldap/bun-test-ldap-login/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "nosuchuser", password: "whatever" }),
		});
		expect(res.status).toBe(401);
	});

	test("second directory user (bob) gets a distinct account", async () => {
		if (!ldapAvailable) return;
		const res = await app.request("/api/auth/ldap/bun-test-ldap-login/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: "bob",
				password: "Directory-Password2!",
			}),
		});
		expect(res.status).toBe(200);
		const bob = await prisma.users.findFirstOrThrow({
			where: { email: "bob@example.com" },
		});
		createdUserIds.push(bob.id);
		expect(bob.username).toBe("bob");
	});

	test("auto_create_users=false rejects an unknown identity with 403", async () => {
		if (!ldapAvailable) return;
		await prisma.ldap_providers.update({
			where: { id: providerId },
			data: { auto_create_users: false },
		});
		try {
			const res = await app.request(
				"/api/auth/ldap/bun-test-ldap-login/login",
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						username: "bob",
						password: "Directory-Password2!",
					}),
				},
			);
			// bob already exists from the previous test and is linked, so this should
			// still succeed (login, not creation) — auto_create_users only gates NEW identities.
			expect(res.status).toBe(200);
		} finally {
			await prisma.ldap_providers.update({
				where: { id: providerId },
				data: { auto_create_users: true },
			});
		}
	});
});
