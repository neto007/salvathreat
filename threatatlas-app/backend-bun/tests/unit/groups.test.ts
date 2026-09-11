/**
 * Contract tests for `backend/app/routers/groups.py`'s port
 * (`src/routers/groups.ts`). Real HTTP requests against a throwaway Hono
 * app instance + the shared Postgres DB (same pattern as
 * `http-contract.test.ts`). Creates and cleans up only rows it creates
 * itself (tagged `bun-test-`); a second, temporary non-admin user is
 * created directly via Prisma (no register/invite endpoint is ported yet)
 * to exercise the admin-only permission checks, and is deleted afterward.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getPasswordHash } from "../../src/auth/password";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { groupsRouter } from "../../src/routers/groups";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/groups", groupsRouter);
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

const createdGroupIds: number[] = [];
let standardUserId: number | undefined;
let adminToken: string;
let standardToken: string;

describe("groups router (shared DB — cleans up after itself)", () => {
	test("setup: login as admin, create a temporary non-admin user", async () => {
		adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		expect(adminToken).toBeTruthy();

		const { prisma } = await import("../../src/database");
		const hashed = await getPasswordHash("bun-test-Passw0rd!");
		const suffix = Date.now();
		const user = await prisma.users.create({
			data: {
				email: `bun-test-standard-${suffix}@example.com`,
				username: `bun-test-standard-${suffix}`,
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

	test("non-admin -> 403 on list", async () => {
		const res = await app.request("/api/groups", {
			headers: authHeaders(standardToken),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Admin role required for this action",
		});
	});

	test("admin create -> 201, field order/shape matches Python contract", async () => {
		const res = await app.request("/api/groups", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				name: `bun-test-group-${Date.now()}`,
				description: "created by bun tests",
				role: "standard",
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			name: string;
			description: string | null;
			role: string;
			scim_external_id: string | null;
			created_at: string;
			members: unknown[];
		};
		expect(Object.keys(body)).toEqual([
			"name",
			"description",
			"role",
			"id",
			"scim_external_id",
			"created_at",
			"members",
		]);
		expect(body.description).toBe("created by bun tests");
		expect(body.role).toBe("standard");
		expect(body.scim_external_id).toBeNull();
		expect(body.members).toEqual([]);
		createdGroupIds.push(body.id);
	});

	test("duplicate name -> 409", async () => {
		const name = `bun-test-group-dup-${Date.now()}`;
		const first = await app.request("/api/groups", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ name, role: "standard" }),
		});
		expect(first.status).toBe(201);
		createdGroupIds.push(((await first.json()) as { id: number }).id);

		const second = await app.request("/api/groups", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ name, role: "standard" }),
		});
		expect(second.status).toBe(409);
		expect(await second.json()).toEqual({
			detail: `Group '${name}' already exists`,
		});
	});

	test("missing required field -> 422 Pydantic-shaped detail", async () => {
		const res = await app.request("/api/groups", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ name: "bun-test-missing-role" }),
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "missing",
					loc: ["body", "role"],
					msg: "Field required",
					input: { name: "bun-test-missing-role" },
				},
			],
		});
	});

	test("get by id -> 200, unknown id -> 404", async () => {
		const id = createdGroupIds[0]!;
		const ok = await app.request(`/api/groups/${id}`, {
			headers: authHeaders(adminToken),
		});
		expect(ok.status).toBe(200);

		const missing = await app.request("/api/groups/999999999", {
			headers: authHeaders(adminToken),
		});
		expect(missing.status).toBe(404);
		expect(await missing.json()).toEqual({ detail: "Group not found" });
	});

	test("update -> only provided keys change (exclude_unset)", async () => {
		const id = createdGroupIds[0]!;
		const res = await app.request(`/api/groups/${id}`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ description: "updated description" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { description: string; role: string };
		expect(body.description).toBe("updated description");
		expect(body.role).toBe("standard"); // untouched
	});

	test("set members -> unknown user ids -> 400 with sorted list", async () => {
		const id = createdGroupIds[0]!;
		const res = await app.request(`/api/groups/${id}/members`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ user_ids: [999999998, 999999997] }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "Unknown user IDs: [999999997, 999999998]",
		});
	});

	test("set members -> valid ids -> 200 with member list", async () => {
		const id = createdGroupIds[0]!;
		const res = await app.request(`/api/groups/${id}/members`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ user_ids: [1] }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			members: {
				id: number;
				email: string;
				username: string;
				full_name: string | null;
			}[];
		};
		expect(body.members).toEqual([
			{ id: 1, email: ADMIN_EMAIL, username: "admin", full_name: "Admin User" },
		]);
	});

	test("add member -> 404 for unknown user", async () => {
		const id = createdGroupIds[0]!;
		const res = await app.request(`/api/groups/${id}/members/999999999`, {
			method: "POST",
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "User not found" });
	});

	test("add member idempotent, then remove", async () => {
		const id = createdGroupIds[0]!;
		const uid = standardUserId!;

		const added = await app.request(`/api/groups/${id}/members/${uid}`, {
			method: "POST",
			headers: authHeaders(adminToken),
		});
		expect(added.status).toBe(200);
		let body = (await added.json()) as { members: { id: number }[] };
		expect(body.members.map((m) => m.id).sort()).toEqual([1, uid].sort());

		// idempotent — adding again doesn't duplicate
		const addedAgain = await app.request(`/api/groups/${id}/members/${uid}`, {
			method: "POST",
			headers: authHeaders(adminToken),
		});
		expect(addedAgain.status).toBe(200);
		body = (await addedAgain.json()) as { members: { id: number }[] };
		expect(body.members.length).toBe(2);

		const removed = await app.request(`/api/groups/${id}/members/${uid}`, {
			method: "DELETE",
			headers: authHeaders(adminToken),
		});
		expect(removed.status).toBe(200);
		body = (await removed.json()) as { members: { id: number }[] };
		expect(body.members.map((m) => m.id)).toEqual([1]);

		// removing again is a no-op, not an error
		const removedAgain = await app.request(`/api/groups/${id}/members/${uid}`, {
			method: "DELETE",
			headers: authHeaders(adminToken),
		});
		expect(removedAgain.status).toBe(200);
	});

	test("delete -> 204, then get -> 404", async () => {
		const id = createdGroupIds[0]!;
		const del = await app.request(`/api/groups/${id}`, {
			method: "DELETE",
			headers: authHeaders(adminToken),
		});
		expect(del.status).toBe(204);

		const getAfter = await app.request(`/api/groups/${id}`, {
			headers: authHeaders(adminToken),
		});
		expect(getAfter.status).toBe(404);
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	for (const id of createdGroupIds) {
		await prisma.groups.deleteMany({ where: { id } });
	}
	if (standardUserId) {
		await prisma.users.deleteMany({ where: { id: standardUserId } });
	}
	await prisma.$disconnect();
});
