/**
 * Regression test for docs/bun-migration-findings.md #2: `list_products`/
 * `delete_product` used to gate their admin bypass on `user.role` (the
 * user's own direct role) instead of `effectiveRole` (direct role OR any
 * group role, whichever is more permissive) — unlike `can_access_product`/
 * `can_edit_product` in the same router, which always used `effectiveRole`
 * correctly. A user who was only admin via a group role could therefore
 * edit any product but not see it in `GET /products` nor delete someone
 * else's via `DELETE /products/:id`. Fixed to use `effectiveRole`
 * consistently; this test is the regression guard.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getPasswordHash } from "../../src/auth/password";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const suffix = Date.now();
const TEST_PASSWORD = "bun-test-Passw0rd!";

let groupAdminUserId: number;
let groupAdminToken: string;
let groupId: number;
let ownerUserId: number;
let ownerProductId: number;

async function login(email: string, password: string): Promise<string> {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, password }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

beforeAll(async () => {
	const hashed = await getPasswordHash(TEST_PASSWORD);

	// A `standard`-role user whose only path to "admin" is a group role —
	// exactly the case `role` (own field) missed but `effectiveRole` covers.
	const groupAdmin = await prisma.users.create({
		data: {
			email: `bun-test-group-admin-${suffix}@example.com`,
			username: `bun-test-group-admin-${suffix}`,
			hashed_password: hashed,
			full_name: "Bun Test Group Admin",
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	groupAdminUserId = groupAdmin.id;

	const group = await prisma.groups.create({
		data: { name: `bun-test-admin-group-${suffix}`, role: "admin" },
	});
	groupId = group.id;
	await prisma.user_groups.create({
		data: { user_id: groupAdminUserId, group_id: groupId },
	});

	groupAdminToken = await login(groupAdmin.email, TEST_PASSWORD);

	// A private product owned by someone else entirely, that groupAdmin has
	// no direct relationship to (not owner, not collaborator, not public).
	const owner = await prisma.users.create({
		data: {
			email: `bun-test-product-owner-${suffix}@example.com`,
			username: `bun-test-product-owner-${suffix}`,
			hashed_password: hashed,
			full_name: "Bun Test Product Owner",
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	ownerUserId = owner.id;
	const product = await prisma.products.create({
		data: {
			name: `bun-test-admin-bypass-product-${suffix}`,
			is_public: false,
			user_id: ownerUserId,
		},
	});
	ownerProductId = product.id;
});

afterAll(async () => {
	await prisma.products
		.deleteMany({ where: { id: ownerProductId } })
		.catch(() => {});
	await prisma.user_groups
		.deleteMany({ where: { group_id: groupId } })
		.catch(() => {});
	await prisma.groups.delete({ where: { id: groupId } }).catch(() => {});
	await prisma.users
		.deleteMany({ where: { id: { in: [groupAdminUserId, ownerUserId] } } })
		.catch(() => {});
});

describe("products.ts admin bypass uses effectiveRole (group-role admin), not just direct role", () => {
	test("GET /products includes another user's private product for a group-role admin", async () => {
		const res = await app.request("/api/products", {
			headers: { authorization: `Bearer ${groupAdminToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number }[];
		expect(body.map((p) => p.id)).toContain(ownerProductId);
	});

	test("DELETE /products/:id on another user's product succeeds for a group-role admin", async () => {
		const res = await app.request(`/api/products/${ownerProductId}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${groupAdminToken}` },
		});
		expect(res.status).toBe(204);
	});
});
