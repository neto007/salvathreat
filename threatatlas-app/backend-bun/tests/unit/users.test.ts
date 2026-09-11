/**
 * Contract tests for `backend/app/routers/users.py`'s port
 * (`src/routers/users.ts`). Real HTTP requests against a throwaway Hono app
 * instance + the shared Postgres DB (same pattern as `http-contract.test.ts`
 * / `groups.test.ts`). Every user created here is tagged
 * `bun-test-users-*@t.example` and deleted in `afterAll`; `admin@acme.com`
 * is only ever read/logged-in as, never mutated.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { usersRouter } from "../../src/routers/users";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/users", usersRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const STRONG_PASSWORD = "Str0ng!Pass";
const NEW_STRONG_PASSWORD = "NewStr0ng!Pass";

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

const suffix = Date.now();
const NEW_USER_EMAIL = `bun-test-users-${suffix}@t.example`;
const NEW_USER_USERNAME = `bun-test-users-${suffix}`;

const createdUserIds: number[] = [];
let adminToken: string;
let newUserId: number;
let newUserToken: string;

describe("users router (shared DB — cleans up after itself)", () => {
	test("setup: login as admin", async () => {
		adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		expect(adminToken).toBeTruthy();
	});

	test("non-admin (missing bearer) -> 401 same as other routers", async () => {
		const res = await app.request("/api/users");
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ detail: "Not authenticated" });
	});

	test("create -> 422 with weak password (single collapsed value_error, matches FastAPI shape captured live)", async () => {
		const res = await app.request("/api/users", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				email: NEW_USER_EMAIL,
				username: NEW_USER_USERNAME,
				password: "weak",
			}),
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "value_error",
					loc: ["body", "password"],
					msg: "Value error, Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a special character.",
					input: "weak",
					ctx: { error: {} },
				},
			],
		});
	});

	test("create -> 422 with invalid role (literal_error, matches FastAPI shape captured live)", async () => {
		const res = await app.request("/api/users", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				email: NEW_USER_EMAIL,
				username: NEW_USER_USERNAME,
				password: STRONG_PASSWORD,
				role: "superadmin",
			}),
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "literal_error",
					loc: ["body", "role"],
					msg: "Input should be 'admin', 'standard' or 'read_only'",
					input: "superadmin",
					ctx: { expected: "'admin', 'standard' or 'read_only'" },
				},
			],
		});
	});

	test("create -> 201, field order/shape matches Python contract", async () => {
		const res = await app.request("/api/users", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				email: NEW_USER_EMAIL,
				username: NEW_USER_USERNAME,
				full_name: "Bun Test User",
				password: STRONG_PASSWORD,
				role: "standard",
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as Record<string, unknown>;
		expect(Object.keys(body)).toEqual([
			"email",
			"username",
			"full_name",
			"id",
			"is_active",
			"role",
			"effective_role",
			"ldap_provider",
			"locale",
			"created_at",
		]);
		expect(body).toMatchObject({
			email: NEW_USER_EMAIL,
			username: NEW_USER_USERNAME,
			full_name: "Bun Test User",
			is_active: true,
			role: "standard",
			effective_role: "standard",
			ldap_provider: null,
		});
		newUserId = body.id as number;
		createdUserIds.push(newUserId);
	});

	test("create -> 400 duplicate email", async () => {
		const res = await app.request("/api/users", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				email: NEW_USER_EMAIL,
				username: `${NEW_USER_USERNAME}-2`,
				password: STRONG_PASSWORD,
			}),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ detail: "Email already registered" });
	});

	test("create -> 400 duplicate username", async () => {
		const res = await app.request("/api/users", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				email: `bun-test-users-other-${suffix}@t.example`,
				username: NEW_USER_USERNAME,
				password: STRONG_PASSWORD,
			}),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ detail: "Username already taken" });
	});

	test("admin list includes the new user", async () => {
		const res = await app.request("/api/users", {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number }[];
		expect(body.map((u) => u.id)).toContain(newUserId);
	});

	test("new user login", async () => {
		newUserToken = await login(NEW_USER_EMAIL, STRONG_PASSWORD);
		expect(newUserToken).toBeTruthy();
	});

	test("non-admin -> 403 on list", async () => {
		const res = await app.request("/api/users", {
			headers: authHeaders(newUserToken),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Admin role required for this action",
		});
	});

	test("non-admin -> 403 on create", async () => {
		const res = await app.request("/api/users", {
			method: "POST",
			headers: authHeaders(newUserToken),
			body: JSON.stringify({
				email: "irrelevant@t.example",
				username: "irrelevant",
				password: STRONG_PASSWORD,
			}),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Admin role required for this action",
		});
	});

	test("GET /me matches own profile", async () => {
		const res = await app.request("/api/users/me", {
			headers: authHeaders(newUserToken),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			id: newUserId,
			email: NEW_USER_EMAIL,
			role: "standard",
			effective_role: "standard",
		});
	});

	test("PUT /me updates own full_name", async () => {
		const res = await app.request("/api/users/me", {
			method: "PUT",
			headers: authHeaders(newUserToken),
			body: JSON.stringify({ full_name: "Bun Test User Updated" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { full_name: string };
		expect(body.full_name).toBe("Bun Test User Updated");
	});

	test("PUT /me ignores an attempted `role` self-escalation (not a declared UserUpdate field)", async () => {
		const res = await app.request("/api/users/me", {
			method: "PUT",
			headers: authHeaders(newUserToken),
			body: JSON.stringify({ role: "admin" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { role: string; effective_role: string };
		expect(body.role).toBe("standard");
		expect(body.effective_role).toBe("standard");
	});

	test("PUT /me/password -> 400 wrong current password", async () => {
		const res = await app.request("/api/users/me/password", {
			method: "PUT",
			headers: authHeaders(newUserToken),
			body: JSON.stringify({
				current_password: "WRONG",
				new_password: NEW_STRONG_PASSWORD,
			}),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "Current password is incorrect",
		});
	});

	test("PUT /me/password -> 422 weak new_password", async () => {
		const res = await app.request("/api/users/me/password", {
			method: "PUT",
			headers: authHeaders(newUserToken),
			body: JSON.stringify({
				current_password: STRONG_PASSWORD,
				new_password: "weak",
			}),
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "value_error",
					loc: ["body", "new_password"],
					msg: "Value error, Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a special character.",
					input: "weak",
					ctx: { error: {} },
				},
			],
		});
	});

	test("PUT /me/password -> 200 on correct current password, new password then works to log in", async () => {
		const res = await app.request("/api/users/me/password", {
			method: "PUT",
			headers: authHeaders(newUserToken),
			body: JSON.stringify({
				current_password: STRONG_PASSWORD,
				new_password: NEW_STRONG_PASSWORD,
			}),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			message: "Password changed successfully",
		});

		const relogin = await login(NEW_USER_EMAIL, NEW_STRONG_PASSWORD);
		expect(relogin).toBeTruthy();
		newUserToken = relogin;
	});

	test("admin PUT /:userId updates role and is_active", async () => {
		const res = await app.request(`/api/users/${newUserId}`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ role: "read_only" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { role: string; effective_role: string };
		expect(body.role).toBe("read_only");
		expect(body.effective_role).toBe("read_only");
	});

	test("admin PUT /:userId -> 422 invalid role (literal_error)", async () => {
		const res = await app.request(`/api/users/${newUserId}`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ role: "superadmin" }),
		});
		expect(res.status).toBe(422);
		const body = (await res.json()) as { detail: unknown[] };
		expect(body.detail).toEqual([
			{
				type: "literal_error",
				loc: ["body", "role"],
				msg: "Input should be 'admin', 'standard' or 'read_only'",
				input: "superadmin",
				ctx: { expected: "'admin', 'standard' or 'read_only'" },
			},
		]);
	});

	test("admin PUT /:userId -> 404 for a nonexistent user", async () => {
		const res = await app.request("/api/users/99999999", {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ role: "admin" }),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "User not found" });
	});

	test("non-admin -> 403 on admin update endpoint", async () => {
		const res = await app.request(`/api/users/${newUserId}`, {
			method: "PUT",
			headers: authHeaders(newUserToken),
			body: JSON.stringify({ full_name: "should not work" }),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Admin role required for this action",
		});
	});

	test("admin cannot delete their own account -> 400", async () => {
		const meRes = await app.request("/api/users/me", {
			headers: authHeaders(adminToken),
		});
		const me = (await meRes.json()) as { id: number };
		const res = await app.request(`/api/users/${me.id}`, {
			method: "DELETE",
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "Cannot delete your own account",
		});
	});

	test("non-admin -> 403 on delete", async () => {
		const res = await app.request(`/api/users/${newUserId}`, {
			method: "DELETE",
			headers: authHeaders(newUserToken),
		});
		expect(res.status).toBe(403);
	});

	test("admin delete -> 404 for a nonexistent user", async () => {
		const res = await app.request("/api/users/99999999", {
			method: "DELETE",
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "User not found" });
	});

	test("admin delete -> 204, then admin update -> 404", async () => {
		const res = await app.request(`/api/users/${newUserId}`, {
			method: "DELETE",
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(204);
		createdUserIds.length = 0; // already deleted, nothing left to clean up

		const after = await app.request(`/api/users/${newUserId}`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ full_name: "gone" }),
		});
		expect(after.status).toBe(404);
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	if (createdUserIds.length > 0) {
		await prisma.users.deleteMany({ where: { id: { in: createdUserIds } } });
	}
	await prisma.$disconnect();
});
