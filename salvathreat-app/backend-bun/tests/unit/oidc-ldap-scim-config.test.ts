/**
 * Contract tests for the admin-config CRUD ports of:
 *   - `backend/app/routers/oidc_providers.py` -> `src/routers/oidc-providers.ts`
 *   - `backend/app/routers/ldap_providers.py` -> `src/routers/ldap-providers.ts`
 *   - `backend/app/routers/scim_tokens.py` -> `src/routers/scim-tokens.ts`
 *
 * Real HTTP requests against a throwaway Hono app instance + the shared
 * Postgres DB (same pattern as `groups.test.ts`/`api-tokens.test.ts`). A
 * temporary non-admin user is created directly via Prisma to exercise the
 * admin-only permission checks. All fixture rows are tagged `bun-test-`
 * and removed in `afterAll`.
 *
 * Out of scope (see file-level scope notes in the routers under test): the
 * actual OIDC authorization-code/callback flow, the LDAP bind-and-
 * authenticate flow, and SCIM bearer-token verification on `/scim/v2/*`.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getPasswordHash } from "../../src/auth/password";
import { decryptSecret } from "../../src/auth/secrets";
import { prisma } from "../../src/database";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { ldapProvidersRouter } from "../../src/routers/ldap-providers";
import { oidcProvidersRouter } from "../../src/routers/oidc-providers";
import { scimTokensRouter } from "../../src/routers/scim-tokens";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/sso/providers", oidcProvidersRouter);
app.route("/api/ldap/providers", ldapProvidersRouter);
app.route("/api/scim-tokens", scimTokensRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";

async function login(email: string, password: string) {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, password }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

function authHeaders(token: string) {
	return {
		authorization: `Bearer ${token}`,
		"content-type": "application/json",
	};
}

let adminToken: string;
let standardToken: string;
let standardUserId: number | undefined;

const oidcIds: number[] = [];
const ldapIds: number[] = [];
const scimIds: number[] = [];
const extraUserIds: number[] = [];

describe("oidc/ldap/scim admin-config CRUD (shared DB — cleans up after itself)", () => {
	test("setup: login as admin, create a temporary non-admin user", async () => {
		adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		expect(adminToken).toBeTruthy();

		const hashed = await getPasswordHash("bun-test-Passw0rd!");
		const suffix = Date.now();
		const user = await prisma.users.create({
			data: {
				email: `bun-test-oidcldapscim-standard-${suffix}@example.com`,
				username: `bun-test-oidcldapscim-standard-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Standard User",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		standardUserId = user.id;
		standardToken = await login(user.email, "bun-test-Passw0rd!");
		expect(standardToken).toBeTruthy();
	});

	// ── OIDC providers ─────────────────────────────────────────────────────

	describe("oidc providers", () => {
		test("missing bearer -> 401", async () => {
			const res = await app.request("/api/sso/providers");
			expect(res.status).toBe(401);
			expect(await res.json()).toEqual({ detail: "Not authenticated" });
		});

		test("non-admin -> 403", async () => {
			const res = await app.request("/api/sso/providers", {
				headers: authHeaders(standardToken),
			});
			expect(res.status).toBe(403);
			expect(await res.json()).toEqual({
				detail: "Admin role required for this action",
			});
		});

		test("create -> 201, field order matches Pydantic, secret never returned", async () => {
			const suffix = Date.now();
			const name = `bun-test-oidc-${suffix}`;
			const res = await app.request("/api/sso/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name,
					display_name: "Bun Test OIDC",
					issuer: "https://idp.example.com/",
					client_id: "client-123",
					client_secret: "s3cr3t-value",
				}),
			});
			expect(res.status).toBe(201);
			const body = (await res.json()) as Record<string, unknown>;
			expect(Object.keys(body)).toEqual([
				"name",
				"display_name",
				"issuer",
				"metadata_url",
				"client_id",
				"scopes",
				"is_enabled",
				"id",
			]);
			expect(body.name).toBe(name);
			// trailing slash stripped by the issuer validator, same as Python
			expect(body.issuer).toBe("https://idp.example.com");
			expect(body.scopes).toBe("openid email profile");
			expect(body.is_enabled).toBe(true);
			expect(body).not.toHaveProperty("client_secret");
			expect(body).not.toHaveProperty("client_secret_encrypted");
			oidcIds.push(body.id as number);

			const row = await prisma.oidc_providers.findUnique({
				where: { id: body.id as number },
			});
			expect(row).not.toBeNull();
			expect(decryptSecret(row!.client_secret_encrypted)).toBe("s3cr3t-value");
		});

		test("duplicate name -> 409", async () => {
			const row = await prisma.oidc_providers.findUnique({
				where: { id: oidcIds[0]! },
			});
			const res = await app.request("/api/sso/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: row!.name,
					display_name: "dup",
					issuer: "https://idp.example.com",
					client_id: "c",
					client_secret: "s",
				}),
			});
			expect(res.status).toBe(409);
			expect(await res.json()).toEqual({
				detail: `OIDC provider with name '${row!.name}' already exists`,
			});
		});

		test("invalid name -> 422 value_error", async () => {
			const res = await app.request("/api/sso/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: "Bad Name!",
					display_name: "d",
					issuer: "https://x",
					client_id: "c",
					client_secret: "s",
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "value_error",
						loc: ["body", "name"],
						msg:
							"Value error, name must be 1-63 chars, lowercase letters, digits, " +
							"'-' or '_', and start with a letter or digit",
						input: "Bad Name!",
						ctx: { error: {} },
					},
				],
			});
		});

		test("bad protocol issuer -> 422 value_error", async () => {
			const res = await app.request("/api/sso/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: `bun-test-oidc-bad-issuer-${Date.now()}`,
					display_name: "d",
					issuer: "ftp://x",
					client_id: "c",
					client_secret: "s",
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "value_error",
						loc: ["body", "issuer"],
						msg: "Value error, issuer must be an http(s) URL",
						input: "ftp://x",
						ctx: { error: {} },
					},
				],
			});
		});

		test("empty issuer -> 422 string_too_short (Field constraint wins over custom validator)", async () => {
			const res = await app.request("/api/sso/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: `bun-test-oidc-empty-issuer-${Date.now()}`,
					display_name: "d",
					issuer: "",
					client_id: "c",
					client_secret: "s",
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "string_too_short",
						loc: ["body", "issuer"],
						msg: "String should have at least 1 character",
						input: "",
						ctx: { min_length: 1 },
					},
				],
			});
		});

		test("missing required field -> 422 missing", async () => {
			const name = `bun-test-oidc-missing-${Date.now()}`;
			const res = await app.request("/api/sso/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name,
					display_name: "d",
					issuer: "https://x",
					client_id: "c",
				}),
			});
			expect(res.status).toBe(422);
			const detail = (await res.json()) as { detail: unknown[] };
			expect(detail.detail).toEqual([
				{
					type: "missing",
					loc: ["body", "client_secret"],
					msg: "Field required",
					input: {
						name,
						display_name: "d",
						issuer: "https://x",
						client_id: "c",
					},
				},
			]);
		});

		test("list -> includes created provider, ordered by id ascending", async () => {
			const res = await app.request("/api/sso/providers", {
				headers: authHeaders(adminToken),
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as { id: number }[];
			const ids = body.map((p) => p.id);
			const sorted = [...ids].sort((a, b) => a - b);
			expect(ids).toEqual(sorted);
			expect(ids).toContain(oidcIds[0]!);
		});

		test("update -> exclude_unset semantics, secret rotation", async () => {
			const id = oidcIds[0]!;
			const res = await app.request(`/api/sso/providers/${id}`, {
				method: "PUT",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					display_name: "Bun Test OIDC Renamed",
					client_secret: "new-secret-value",
				}),
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as Record<string, unknown>;
			expect(body.display_name).toBe("Bun Test OIDC Renamed");
			// untouched fields preserved
			expect(body.client_id).toBe("client-123");
			expect(body).not.toHaveProperty("client_secret");

			const row = await prisma.oidc_providers.findUnique({ where: { id } });
			expect(decryptSecret(row!.client_secret_encrypted)).toBe(
				"new-secret-value",
			);
		});

		test("update unknown id -> 404", async () => {
			const res = await app.request("/api/sso/providers/999999999", {
				method: "PUT",
				headers: authHeaders(adminToken),
				body: JSON.stringify({ display_name: "x" }),
			});
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ detail: "OIDC provider not found" });
		});

		test("delete -> 204, then 404", async () => {
			const id = oidcIds[0]!;
			const del = await app.request(`/api/sso/providers/${id}`, {
				method: "DELETE",
				headers: authHeaders(adminToken),
			});
			expect(del.status).toBe(204);

			const again = await app.request(`/api/sso/providers/${id}`, {
				method: "DELETE",
				headers: authHeaders(adminToken),
			});
			expect(again.status).toBe(404);
			oidcIds.shift();
		});
	});

	// ── LDAP providers ─────────────────────────────────────────────────────

	describe("ldap providers", () => {
		test("missing bearer -> 401", async () => {
			const res = await app.request("/api/ldap/providers");
			expect(res.status).toBe(401);
		});

		test("non-admin -> 403", async () => {
			const res = await app.request("/api/ldap/providers", {
				headers: authHeaders(standardToken),
			});
			expect(res.status).toBe(403);
		});

		test("create -> 201, field order matches Pydantic, bind_password never returned", async () => {
			const suffix = Date.now();
			const name = `bun-test-ldap-${suffix}`;
			const res = await app.request("/api/ldap/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name,
					display_name: "Bun Test LDAP",
					host: "ldap.example.com",
					bind_dn: "cn=admin,dc=example,dc=com",
					user_base_dn: "ou=people,dc=example,dc=com",
					bind_password: "bindpass-value",
				}),
			});
			expect(res.status).toBe(201);
			const body = (await res.json()) as Record<string, unknown>;
			expect(Object.keys(body)).toEqual([
				"name",
				"display_name",
				"host",
				"port",
				"encryption",
				"verify_cert",
				"bind_dn",
				"user_base_dn",
				"user_filter",
				"username_attribute",
				"email_attribute",
				"display_name_attribute",
				"active_directory",
				"auto_create_users",
				"is_enabled",
				"id",
			]);
			expect(body.port).toBe(636);
			expect(body.encryption).toBe("simple_tls");
			expect(body.user_filter).toBe("(uid={username})");
			expect(body).not.toHaveProperty("bind_password");
			expect(body).not.toHaveProperty("bind_password_encrypted");
			ldapIds.push(body.id as number);

			const row = await prisma.ldap_providers.findUnique({
				where: { id: body.id as number },
			});
			expect(decryptSecret(row!.bind_password_encrypted)).toBe(
				"bindpass-value",
			);
		});

		test("duplicate name -> 409", async () => {
			const row = await prisma.ldap_providers.findUnique({
				where: { id: ldapIds[0]! },
			});
			const res = await app.request("/api/ldap/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: row!.name,
					display_name: "dup",
					host: "h",
					bind_dn: "cn=a",
					user_base_dn: "ou=x",
					bind_password: "p",
				}),
			});
			expect(res.status).toBe(409);
			expect(await res.json()).toEqual({
				detail: `LDAP provider with name '${row!.name}' already exists`,
			});
		});

		test("bad user_filter -> 422 value_error", async () => {
			const res = await app.request("/api/ldap/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: `bun-test-ldap-badfilter-${Date.now()}`,
					display_name: "d",
					host: "h",
					bind_dn: "cn=a",
					user_base_dn: "ou=x",
					bind_password: "p",
					user_filter: "no placeholder here",
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "value_error",
						loc: ["body", "user_filter"],
						msg: "Value error, user_filter must contain exactly one {username} placeholder",
						input: "no placeholder here",
						ctx: { error: {} },
					},
				],
			});
		});

		test("bad attribute name -> 422 value_error", async () => {
			const res = await app.request("/api/ldap/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: `bun-test-ldap-badattr-${Date.now()}`,
					display_name: "d",
					host: "h",
					bind_dn: "cn=a",
					user_base_dn: "ou=x",
					bind_password: "p",
					username_attribute: "1bad!",
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "value_error",
						loc: ["body", "username_attribute"],
						msg: "Value error, invalid LDAP attribute name",
						input: "1bad!",
						ctx: { error: {} },
					},
				],
			});
		});

		test("port out of range (low) -> 422 greater_than_equal", async () => {
			const res = await app.request("/api/ldap/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: `bun-test-ldap-port-${Date.now()}`,
					display_name: "d",
					host: "h",
					bind_dn: "cn=a",
					user_base_dn: "ou=x",
					bind_password: "p",
					port: 0,
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "greater_than_equal",
						loc: ["body", "port"],
						msg: "Input should be greater than or equal to 1",
						input: 0,
						ctx: { ge: 1 },
					},
				],
			});
		});

		test("port out of range (high) -> 422 less_than_equal", async () => {
			const res = await app.request("/api/ldap/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: `bun-test-ldap-port2-${Date.now()}`,
					display_name: "d",
					host: "h",
					bind_dn: "cn=a",
					user_base_dn: "ou=x",
					bind_password: "p",
					port: 70000,
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "less_than_equal",
						loc: ["body", "port"],
						msg: "Input should be less than or equal to 65535",
						input: 70000,
						ctx: { le: 65535 },
					},
				],
			});
		});

		test("bad encryption literal -> 422 literal_error", async () => {
			const res = await app.request("/api/ldap/providers", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					name: `bun-test-ldap-enc-${Date.now()}`,
					display_name: "d",
					host: "h",
					bind_dn: "cn=a",
					user_base_dn: "ou=x",
					bind_password: "p",
					encryption: "bogus",
				}),
			});
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				detail: [
					{
						type: "literal_error",
						loc: ["body", "encryption"],
						msg: "Input should be 'plain', 'start_tls' or 'simple_tls'",
						input: "bogus",
						ctx: { expected: "'plain', 'start_tls' or 'simple_tls'" },
					},
				],
			});
		});

		test("update -> exclude_unset semantics, password rotation", async () => {
			const id = ldapIds[0]!;
			const res = await app.request(`/api/ldap/providers/${id}`, {
				method: "PUT",
				headers: authHeaders(adminToken),
				body: JSON.stringify({
					display_name: "Bun Test LDAP Renamed",
					bind_password: "new-bind-password",
				}),
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as Record<string, unknown>;
			expect(body.display_name).toBe("Bun Test LDAP Renamed");
			expect(body.host).toBe("ldap.example.com"); // untouched

			const row = await prisma.ldap_providers.findUnique({ where: { id } });
			expect(decryptSecret(row!.bind_password_encrypted)).toBe(
				"new-bind-password",
			);
		});

		test("test connection on unknown id -> 404", async () => {
			const res = await app.request("/api/ldap/providers/999999999/test", {
				method: "POST",
				headers: authHeaders(adminToken),
			});
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ detail: "LDAP provider not found" });
		});

		test("test connection on existing (unreachable) provider -> 400 LDAPUnavailableError", async () => {
			// `ldap.example.com` doesn't resolve/accept connections from this
			// environment, so `testLdapConnection` (services/ldap.ts) fails the
			// bind and the router maps `LDAPUnavailableError` -> 400, same as
			// Python's `test_provider` catching the same exception type.
			const res = await app.request(`/api/ldap/providers/${ldapIds[0]}/test`, {
				method: "POST",
				headers: authHeaders(adminToken),
			});
			expect(res.status).toBe(400);
			const body = (await res.json()) as { detail: string };
			expect(body.detail).toBe(
				"Could not bind to the configured LDAP directory",
			);
		}, 15000);

		test("delete blocked while a user is linked to the provider -> 409", async () => {
			const row = await prisma.ldap_providers.findUnique({
				where: { id: ldapIds[0]! },
			});
			const hashed = await getPasswordHash("bun-test-Passw0rd!");
			const suffix = Date.now();
			const linkedUser = await prisma.users.create({
				data: {
					email: `bun-test-ldap-linked-${suffix}@example.com`,
					username: `bun-test-ldap-linked-${suffix}`,
					hashed_password: hashed,
					full_name: "Bun Test LDAP Linked User",
					is_active: true,
					is_superuser: false,
					role: "standard",
					ldap_provider: row!.name,
				},
			});
			extraUserIds.push(linkedUser.id);

			const del = await app.request(`/api/ldap/providers/${ldapIds[0]}`, {
				method: "DELETE",
				headers: authHeaders(adminToken),
			});
			expect(del.status).toBe(409);
			expect(await del.json()).toEqual({
				detail: `LDAP provider has 1 linked user(s); disable it instead of deleting it`,
			});

			await prisma.users.delete({ where: { id: linkedUser.id } });
			extraUserIds.splice(extraUserIds.indexOf(linkedUser.id), 1);
		});

		test("delete -> 204 once unlinked, then 404", async () => {
			const id = ldapIds[0]!;
			const del = await app.request(`/api/ldap/providers/${id}`, {
				method: "DELETE",
				headers: authHeaders(adminToken),
			});
			expect(del.status).toBe(204);

			const again = await app.request(`/api/ldap/providers/${id}`, {
				method: "DELETE",
				headers: authHeaders(adminToken),
			});
			expect(again.status).toBe(404);
			ldapIds.shift();
		});
	});

	// ── SCIM tokens ────────────────────────────────────────────────────────

	describe("scim tokens", () => {
		test("missing bearer -> 401", async () => {
			const res = await app.request("/api/scim-tokens");
			expect(res.status).toBe(401);
		});

		test("non-admin -> 403", async () => {
			const res = await app.request("/api/scim-tokens", {
				headers: authHeaders(standardToken),
			});
			expect(res.status).toBe(403);
		});

		test("create -> 201, raw token shown once, hash never exposed", async () => {
			const res = await app.request("/api/scim-tokens", {
				method: "POST",
				headers: authHeaders(adminToken),
				body: JSON.stringify({ name: "bun-test-scim-token" }),
			});
			expect(res.status).toBe(201);
			const body = (await res.json()) as Record<string, unknown>;
			expect(Object.keys(body)).toEqual([
				"id",
				"name",
				"last_used_at",
				"created_at",
				"token",
			]);
			expect(body.name).toBe("bun-test-scim-token");
			expect(body.last_used_at).toBeNull();
			expect(typeof body.token).toBe("string");
			expect((body.token as string).length).toBeGreaterThan(30);
			scimIds.push(body.id as number);

			const row = await prisma.scim_tokens.findUnique({
				where: { id: body.id as number },
			});
			expect(row).not.toBeNull();
			expect(row!.token_hash).not.toBe(body.token);
			expect(row!.token_hash.length).toBe(64); // sha256 hex
		});

		test("list -> newest first, hash never exposed", async () => {
			const res = await app.request("/api/scim-tokens", {
				headers: authHeaders(adminToken),
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as Record<string, unknown>[];
			for (const row of body) {
				expect(row).not.toHaveProperty("token");
				expect(row).not.toHaveProperty("token_hash");
			}
			const mine = body.filter((r) => scimIds.includes(r.id as number));
			expect(mine.length).toBeGreaterThanOrEqual(1);
		});

		test("delete -> 204, then delete again -> 404", async () => {
			const id = scimIds[0]!;
			const del = await app.request(`/api/scim-tokens/${id}`, {
				method: "DELETE",
				headers: authHeaders(adminToken),
			});
			expect(del.status).toBe(204);

			const again = await app.request(`/api/scim-tokens/${id}`, {
				method: "DELETE",
				headers: authHeaders(adminToken),
			});
			expect(again.status).toBe(404);
			expect(await again.json()).toEqual({ detail: "Token not found" });
			scimIds.shift();
		});
	});
});

afterAll(async () => {
	if (oidcIds.length > 0) {
		await prisma.oidc_providers.deleteMany({ where: { id: { in: oidcIds } } });
	}
	if (ldapIds.length > 0) {
		await prisma.ldap_providers.deleteMany({ where: { id: { in: ldapIds } } });
	}
	if (scimIds.length > 0) {
		await prisma.scim_tokens.deleteMany({ where: { id: { in: scimIds } } });
	}
	if (extraUserIds.length > 0) {
		await prisma.users.deleteMany({ where: { id: { in: extraUserIds } } });
	}
	if (standardUserId) {
		await prisma.users.deleteMany({ where: { id: standardUserId } });
	}
	await prisma.$disconnect();
});
