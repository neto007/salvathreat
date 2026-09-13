/**
 * Contract tests for `backend/app/routers/collaborators.py`'s port
 * (`src/routers/collaborators.ts`). Real HTTP requests against a throwaway
 * Hono app instance + the shared Postgres DB (same pattern as
 * `http-contract.test.ts` / `groups.test.ts`).
 *
 * Also regression-tests the fix for the quirks documented at the top of
 * `src/routers/collaborators.ts` / logged in docs/bun-migration-findings.md
 * #10/#11: `can_manage_collaborators` and `list_collaborators` used to have
 * NO admin bypass at all (admin got 403 on a product it neither owned nor
 * collaborated on); `list_product_members` always bypassed for admins but
 * checked `role` instead of `effectiveRole`. All three now consistently use
 * `effectiveRole === "admin"`.
 *
 * Two temporary "product owner"/"collaborator" users (tagged
 * `bun-test-collab-*@t.example`) and one temporary product are created
 * directly via Prisma / the products API and deleted in `afterAll`;
 * `admin@acme.com` is only ever read/logged-in as, never mutated.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getPasswordHash } from "../../src/auth/password";
import { prisma } from "../../src/database";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { collaboratorsRouter } from "../../src/routers/collaborators";
import { productsRouter } from "../../src/routers/products";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/products", productsRouter);
app.route("/api/products", collaboratorsRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const PASSWORD = "bun-test-Passw0rd!";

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
const createdUserIds: number[] = [];
let productId: number;
let adminToken: string;
let adminId: number;
let ownerToken: string;
let ownerId: number;
let collabToken: string;
let collabId: number;

describe("collaborators router (shared DB — cleans up after itself)", () => {
	test("setup: login as admin, create owner + collaborator users, owner creates a product", async () => {
		adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		expect(adminToken).toBeTruthy();
		const me = (await (
			await app.request("/api/auth/me", { headers: authHeaders(adminToken) })
		).json()) as { id: number };
		adminId = me.id;

		const hashed = await getPasswordHash(PASSWORD);
		const owner = await prisma.users.create({
			data: {
				email: `bun-test-collab-owner-${suffix}@t.example`,
				username: `bun-test-collab-owner-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Owner",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		ownerId = owner.id;
		createdUserIds.push(ownerId);

		const collab = await prisma.users.create({
			data: {
				email: `bun-test-collab-member-${suffix}@t.example`,
				username: `bun-test-collab-member-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Collaborator",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		collabId = collab.id;
		createdUserIds.push(collabId);

		ownerToken = await login(owner.email, PASSWORD);
		collabToken = await login(collab.email, PASSWORD);
		expect(ownerToken).toBeTruthy();
		expect(collabToken).toBeTruthy();

		const productRes = await app.request("/api/products", {
			method: "POST",
			headers: authHeaders(ownerToken),
			body: JSON.stringify({ name: `bun-test-collab-product-${suffix}` }),
		});
		expect(productRes.status).toBe(201);
		const product = (await productRes.json()) as { id: number };
		productId = product.id;
	});

	test("list members before any collaborator: owner + all admins", async () => {
		const res = await app.request(`/api/products/${productId}/members`, {
			headers: authHeaders(ownerToken),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number }[];
		expect(body.map((u) => u.id).sort((a, b) => a - b)).toEqual(
			[ownerId, adminId].sort((a, b) => a - b),
		);
	});

	test("list collaborators: empty initially", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			headers: authHeaders(ownerToken),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	test("product not found -> 404", async () => {
		const res = await app.request("/api/products/999999999/collaborators", {
			headers: authHeaders(ownerToken),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Product not found" });
	});

	test("add collaborator -> 422 invalid role (literal_error, matches FastAPI shape captured live)", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(ownerToken),
			body: JSON.stringify({ user_id: collabId, role: "superowner" }),
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "literal_error",
					loc: ["body", "role"],
					msg: "Input should be 'owner', 'editor' or 'viewer'",
					input: "superowner",
					ctx: { expected: "'owner', 'editor' or 'viewer'" },
				},
			],
		});
	});

	test("add collaborator -> 404 unknown user_id", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(ownerToken),
			body: JSON.stringify({ user_id: 999999999, role: "viewer" }),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "User not found" });
	});

	test("add product owner as collaborator -> 400", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(ownerToken),
			body: JSON.stringify({ user_id: ownerId, role: "viewer" }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "Cannot add product owner as collaborator",
		});
	});

	test("admin (not owner, not collaborator) -> 201 adding a collaborator (fixed: effectiveRole now bypasses can_manage_collaborators)", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ user_id: collabId, role: "viewer" }),
		});
		expect(res.status).toBe(201);

		// Clean up so the later "owner adds collaborator" test still starts
		// from an empty collaborator list, same as before this ran.
		const del = await app.request(
			`/api/products/${productId}/collaborators/${collabId}`,
			{ method: "DELETE", headers: authHeaders(adminToken) },
		);
		expect(del.status).toBe(204);
	});

	test("admin (not owner, not collaborator) -> 200 viewing collaborators (fixed: effectiveRole now bypasses list_collaborators too)", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	test("admin -> 200 viewing product members (effectiveRole admin bypass)", async () => {
		const res = await app.request(`/api/products/${productId}/members`, {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(200);
	});

	test("owner adds collaborator with default role -> 201, viewer, field order matches Python contract", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(ownerToken),
			body: JSON.stringify({ user_id: collabId }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as Record<string, unknown>;
		expect(Object.keys(body)).toEqual([
			"id",
			"product_id",
			"user_id",
			"role",
			"added_by",
			"added_at",
			"user_email",
			"user_username",
			"user_full_name",
			"added_by_username",
		]);
		expect(body).toMatchObject({
			product_id: productId,
			user_id: collabId,
			role: "viewer",
			added_by: ownerId,
			user_username: `bun-test-collab-member-${suffix}`,
			user_full_name: "Bun Test Collaborator",
			added_by_username: `bun-test-collab-owner-${suffix}`,
		});
	});

	test("add same collaborator again -> 400 already a collaborator", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(ownerToken),
			body: JSON.stringify({ user_id: collabId, role: "editor" }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "User is already a collaborator",
		});
	});

	test("list members now includes the collaborator too", async () => {
		const res = await app.request(`/api/products/${productId}/members`, {
			headers: authHeaders(ownerToken),
		});
		const body = (await res.json()) as { id: number }[];
		expect(body.map((u) => u.id).sort((a, b) => a - b)).toEqual(
			[ownerId, adminId, collabId].sort((a, b) => a - b),
		);
	});

	test("viewer collaborator -> 403 trying to manage collaborators (only owner-role can manage)", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(collabToken),
			body: JSON.stringify({ user_id: ownerId, role: "viewer" }),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Not authorized to manage collaborators",
		});
	});

	test("viewer collaborator CAN view the collaborators list (has_access includes any collaborator)", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			headers: authHeaders(collabToken),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { user_id: number }[];
		expect(body.map((c) => c.user_id)).toEqual([collabId]);
	});

	test("update collaborator role -> 200, viewer -> editor", async () => {
		const res = await app.request(
			`/api/products/${productId}/collaborators/${collabId}`,
			{
				method: "PUT",
				headers: authHeaders(ownerToken),
				body: JSON.stringify({ role: "editor" }),
			},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { role: string };
		expect(body.role).toBe("editor");
	});

	test("update nonexistent collaborator -> 404", async () => {
		const res = await app.request(
			`/api/products/${productId}/collaborators/999999999`,
			{
				method: "PUT",
				headers: authHeaders(ownerToken),
				body: JSON.stringify({ role: "editor" }),
			},
		);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Collaborator not found" });
	});

	test("editor collaborator CAN now manage collaborators only if promoted to owner role; editor alone still cannot", async () => {
		const res = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(collabToken),
			body: JSON.stringify({ user_id: adminId, role: "viewer" }),
		});
		expect(res.status).toBe(403);
	});

	test("promote collaborator to owner role, then it CAN manage collaborators", async () => {
		const promote = await app.request(
			`/api/products/${productId}/collaborators/${collabId}`,
			{
				method: "PUT",
				headers: authHeaders(ownerToken),
				body: JSON.stringify({ role: "owner" }),
			},
		);
		expect(promote.status).toBe(200);

		const add = await app.request(`/api/products/${productId}/collaborators`, {
			method: "POST",
			headers: authHeaders(collabToken),
			body: JSON.stringify({ user_id: adminId, role: "viewer" }),
		});
		expect(add.status).toBe(201);

		// clean up the extra collaborator this test added
		const del = await app.request(
			`/api/products/${productId}/collaborators/${adminId}`,
			{ method: "DELETE", headers: authHeaders(ownerToken) },
		);
		expect(del.status).toBe(204);

		// demote back to viewer for the remaining tests
		const demote = await app.request(
			`/api/products/${productId}/collaborators/${collabId}`,
			{
				method: "PUT",
				headers: authHeaders(ownerToken),
				body: JSON.stringify({ role: "viewer" }),
			},
		);
		expect(demote.status).toBe(200);
	});

	test("remove collaborator -> 204, then remove again -> 404", async () => {
		const res = await app.request(
			`/api/products/${productId}/collaborators/${collabId}`,
			{ method: "DELETE", headers: authHeaders(ownerToken) },
		);
		expect(res.status).toBe(204);

		const again = await app.request(
			`/api/products/${productId}/collaborators/${collabId}`,
			{ method: "DELETE", headers: authHeaders(ownerToken) },
		);
		expect(again.status).toBe(404);
		expect(await again.json()).toEqual({ detail: "Collaborator not found" });
	});
});

afterAll(async () => {
	// The invite flow's side effect (notifyInvitation) leaves a row in
	// `notifications` that nothing else in this file deletes — found live via
	// a leftover-row check after a full test suite run (`select * from
	// notifications` was non-empty with titles referencing this file's
	// tagged product names). Clean those up too, not just the product/users.
	await prisma.notifications.deleteMany({
		where: { title: { contains: "bun-test-collab-product" } },
	});
	if (productId) {
		await prisma.products.deleteMany({ where: { id: productId } });
	}
	if (createdUserIds.length > 0) {
		await prisma.users.deleteMany({ where: { id: { in: createdUserIds } } });
	}
});
