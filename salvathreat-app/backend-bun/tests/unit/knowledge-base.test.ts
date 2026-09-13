/**
 * Contract tests for the ports of `backend/app/routers/frameworks.py`,
 * `threats.py` and `mitigations.py` (`src/routers/frameworks.ts`,
 * `threats.ts`, `mitigations.ts`). Real HTTP requests against a throwaway
 * Hono app instance + the shared Postgres DB (same pattern as
 * `http-contract.test.ts` / `groups.test.ts`). Creates and cleans up only
 * rows it creates itself; three temporary users are created directly via
 * Prisma (no register/invite endpoint is ported yet) to exercise the
 * permission checks:
 *   - a `standard` role user (write access, not an admin)
 *   - a second `standard` user, to exercise ownership checks between two
 *     non-admin users
 *   - a `role: "admin"` (but `is_superuser: false`) user — the ownership
 *     bypass in these three routers used to gate on the legacy
 *     `is_superuser` boolean instead of `effective_role` (see
 *     docs/bun-migration-findings.md #16), so this user used to pass
 *     `require_standard_or_admin` but still get blocked from the
 *     `is_superuser`-gated branches. Now fixed to use `effectiveRole`
 *     consistently; this user is a regression test that it stays fixed.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getPasswordHash } from "../../src/auth/password";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { frameworksRouter } from "../../src/routers/frameworks";
import { mitigationsRouter } from "../../src/routers/mitigations";
import { threatsRouter } from "../../src/routers/threats";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/frameworks", frameworksRouter);
app.route("/api/threats", threatsRouter);
app.route("/api/mitigations", mitigationsRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const TEST_PASSWORD = "bun-test-Passw0rd!";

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
const createdFrameworkIds: number[] = [];
const createdThreatIds: number[] = [];
const createdMitigationIds: number[] = [];

let adminToken: string;
let standardToken: string;
let standardUserId: number;
let otherStandardToken: string;
let otherStandardUserId: number;
/** role='admin' but is_superuser=false — regression-tests the fixed RBAC-vs-legacy-flag quirk (see file header). */
let fakeAdminToken: string;
let fakeAdminUserId: number;

describe("frameworks/threats/mitigations routers (shared DB — cleans up after itself)", () => {
	test("setup: login as admin, create temporary test users", async () => {
		adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		expect(adminToken).toBeTruthy();

		const { prisma } = await import("../../src/database");
		const hashed = await getPasswordHash(TEST_PASSWORD);

		const standardUser = await prisma.users.create({
			data: {
				email: `bun-test-kb-standard-${suffix}@example.com`,
				username: `bun-test-kb-standard-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Standard",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		standardUserId = standardUser.id;
		createdUserIds.push(standardUserId);
		standardToken = await login(standardUser.email, TEST_PASSWORD);

		const otherStandardUser = await prisma.users.create({
			data: {
				email: `bun-test-kb-standard2-${suffix}@example.com`,
				username: `bun-test-kb-standard2-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Standard 2",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		otherStandardUserId = otherStandardUser.id;
		createdUserIds.push(otherStandardUserId);
		otherStandardToken = await login(otherStandardUser.email, TEST_PASSWORD);

		const fakeAdmin = await prisma.users.create({
			data: {
				email: `bun-test-kb-fakeadmin-${suffix}@example.com`,
				username: `bun-test-kb-fakeadmin-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Role-Admin Non-Superuser",
				is_active: true,
				is_superuser: false,
				role: "admin",
			},
		});
		fakeAdminUserId = fakeAdmin.id;
		createdUserIds.push(fakeAdminUserId);
		fakeAdminToken = await login(fakeAdmin.email, TEST_PASSWORD);
	});

	// ── frameworks ──────────────────────────────────────────────────────────

	test("GET /frameworks -> 200, includes global STRIDE framework", async () => {
		const res = await app.request("/api/frameworks", {
			headers: authHeaders(standardToken),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { name: string; is_custom: boolean }[];
		expect(body.some((f) => f.name === "STRIDE" && f.is_custom === false)).toBe(
			true,
		);
	});

	test("POST /frameworks as read_only-equivalent -> not applicable; as standard -> 201, forces is_custom/user_id server-side", async () => {
		const res = await app.request("/api/frameworks", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({
				name: `bun-test-framework-${suffix}`,
				description: "test",
				// Client-supplied is_custom/user_id must be ignored on create.
				is_custom: false,
				user_id: otherStandardUserId,
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			name: string;
			is_custom: boolean;
			user_id: number;
			description: string | null;
			created_at: string;
			updated_at: string;
		};
		expect(Object.keys(body)).toEqual([
			"name",
			"description",
			"is_custom",
			"user_id",
			"id",
			"created_at",
			"updated_at",
		]);
		expect(body.is_custom).toBe(true);
		expect(body.user_id).toBe(standardUserId);
		createdFrameworkIds.push(body.id);
	});

	test("POST /frameworks duplicate name -> 400", async () => {
		const res = await app.request("/api/frameworks", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({ name: `bun-test-framework-${suffix}` }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: `Framework with name 'bun-test-framework-${suffix}' already exists`,
		});
	});

	test("GET /frameworks/:id as a stranger -> 403", async () => {
		const id = createdFrameworkIds[0]!;
		const res = await app.request(`/api/frameworks/${id}`, {
			headers: authHeaders(otherStandardToken),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "You do not have access to this custom framework",
		});
	});

	test("GET /frameworks/:id nonexistent -> 404", async () => {
		const res = await app.request("/api/frameworks/99999999", {
			headers: authHeaders(standardToken),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({
			detail: "Framework with id 99999999 not found",
		});
	});

	test("PUT /frameworks/:id as a stranger -> 403; as owner -> 200, exclude_unset applied", async () => {
		const id = createdFrameworkIds[0]!;
		const forbidden = await app.request(`/api/frameworks/${id}`, {
			method: "PUT",
			headers: authHeaders(otherStandardToken),
			body: JSON.stringify({ description: "hijack" }),
		});
		expect(forbidden.status).toBe(403);
		expect(await forbidden.json()).toEqual({
			detail: "You can only update your own custom frameworks",
		});

		const ok = await app.request(`/api/frameworks/${id}`, {
			method: "PUT",
			headers: authHeaders(standardToken),
			body: JSON.stringify({ description: "updated description" }),
		});
		expect(ok.status).toBe(200);
		const body = (await ok.json()) as { description: string; name: string };
		expect(body.description).toBe("updated description");
		expect(body.name).toBe(`bun-test-framework-${suffix}`);
	});

	test("role=admin but is_superuser=false CAN update a standard framework (fixed: effectiveRole, not is_superuser)", async () => {
		// STRIDE (id 1) is a standard, non-custom, seeded framework.
		const before = await (
			await app.request("/api/frameworks/1", {
				headers: authHeaders(fakeAdminToken),
			})
		).json();
		const originalDescription = (before as { description: string }).description;

		const res = await app.request("/api/frameworks/1", {
			method: "PUT",
			headers: authHeaders(fakeAdminToken),
			body: JSON.stringify({ description: originalDescription }), // no-op update, just prove 200
		});
		expect(res.status).toBe(200);
	});

	test("real superuser admin CAN update a standard framework, then revert it back", async () => {
		const before = await (
			await app.request("/api/frameworks/1", {
				headers: authHeaders(adminToken),
			})
		).json();
		const originalDescription = (before as { description: string }).description;

		const res = await app.request("/api/frameworks/1", {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ description: originalDescription }), // no-op update, just prove 200
		});
		expect(res.status).toBe(200);
	});

	test("DELETE /frameworks/:id as a stranger -> 403; as owner -> 204, then 404", async () => {
		const id = createdFrameworkIds[0]!;
		const forbidden = await app.request(`/api/frameworks/${id}`, {
			method: "DELETE",
			headers: authHeaders(otherStandardToken),
		});
		expect(forbidden.status).toBe(403);

		const del = await app.request(`/api/frameworks/${id}`, {
			method: "DELETE",
			headers: authHeaders(standardToken),
		});
		expect(del.status).toBe(204);

		const getAfter = await app.request(`/api/frameworks/${id}`, {
			headers: authHeaders(standardToken),
		});
		expect(getAfter.status).toBe(404);
		createdFrameworkIds.length = 0;
	});

	// ── threats ─────────────────────────────────────────────────────────────

	let threatFrameworkId: number;

	test("setup a fresh custom framework to hang threats/mitigations off of", async () => {
		const res = await app.request("/api/frameworks", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({ name: `bun-test-threat-framework-${suffix}` }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: number };
		threatFrameworkId = body.id;
		createdFrameworkIds.push(threatFrameworkId);
	});

	test("POST /threats -> 201, field order matches Python declaration order", async () => {
		const res = await app.request("/api/threats", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({
				name: `bun-test-threat-${suffix}`,
				category: "Spoofing",
				framework_id: threatFrameworkId,
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: number };
		expect(Object.keys(body)).toEqual([
			"name",
			"description",
			"category",
			"user_id",
			"id",
			"framework_id",
			"is_custom",
			"is_modified",
			"original_name",
			"original_description",
			"original_category",
			"created_at",
			"updated_at",
		]);
		createdThreatIds.push(body.id);
	});

	test("GET /threats?framework_id=&is_custom= filters correctly", async () => {
		const res = await app.request(
			`/api/threats?framework_id=${threatFrameworkId}&is_custom=true`,
			{ headers: authHeaders(standardToken) },
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number }[];
		expect(body.map((t) => t.id)).toContain(createdThreatIds[0]!);
	});

	test("GET /threats?is_custom=notabool -> 422 bool_parsing", async () => {
		const res = await app.request("/api/threats?is_custom=notabool", {
			headers: authHeaders(standardToken),
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "bool_parsing",
					loc: ["query", "is_custom"],
					msg: "Input should be a valid boolean, unable to interpret input",
					input: "notabool",
				},
			],
		});
	});

	test("modify a predefined threat -> snapshots originals, then /revert restores them", async () => {
		// Threat id 1 is a seeded, predefined (is_custom=false) threat.
		const before = await (
			await app.request("/api/threats/1", { headers: authHeaders(adminToken) })
		).json();
		const { name: originalName, category: originalCategory } = before as {
			name: string;
			category: string | null;
		};

		const updated = await app.request("/api/threats/1", {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ name: "temporarily renamed" }),
		});
		expect(updated.status).toBe(200);
		const updatedBody = (await updated.json()) as {
			is_modified: boolean;
			original_name: string;
			name: string;
		};
		expect(updatedBody.is_modified).toBe(true);
		expect(updatedBody.original_name).toBe(originalName);
		expect(updatedBody.name).toBe("temporarily renamed");

		const reverted = await app.request("/api/threats/1/revert", {
			method: "POST",
			headers: authHeaders(adminToken),
		});
		expect(reverted.status).toBe(200);
		const revertedBody = (await reverted.json()) as {
			name: string;
			category: string | null;
			is_modified: boolean;
			original_name: string | null;
		};
		expect(revertedBody.name).toBe(originalName);
		expect(revertedBody.category).toBe(originalCategory);
		expect(revertedBody.is_modified).toBe(false);
		expect(revertedBody.original_name).toBeNull();
	});

	test("POST /threats/:id/revert on a never-modified predefined threat -> 400", async () => {
		const res = await app.request("/api/threats/2/revert", {
			method: "POST",
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "Threat has not been modified",
		});
	});

	test("DELETE /threats/:id as a stranger -> 403; as owner -> 204 (cascades diagram_threats)", async () => {
		const id = createdThreatIds[0]!;
		const forbidden = await app.request(`/api/threats/${id}`, {
			method: "DELETE",
			headers: authHeaders(otherStandardToken),
		});
		expect(forbidden.status).toBe(403);

		const del = await app.request(`/api/threats/${id}`, {
			method: "DELETE",
			headers: authHeaders(standardToken),
		});
		expect(del.status).toBe(204);
		createdThreatIds.length = 0;
	});

	// ── mitigations ─────────────────────────────────────────────────────────

	test("POST /mitigations -> 201, field order matches Python declaration order", async () => {
		const res = await app.request("/api/mitigations", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({
				name: `bun-test-mitigation-${suffix}`,
				framework_id: threatFrameworkId,
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: number };
		expect(Object.keys(body)).toEqual([
			"name",
			"description",
			"category",
			"user_id",
			"id",
			"framework_id",
			"is_custom",
			"is_modified",
			"original_name",
			"original_description",
			"original_category",
			"created_at",
			"updated_at",
		]);
		createdMitigationIds.push(body.id);
	});

	test("PUT /mitigations/:id moving to a framework the user cannot access -> 403", async () => {
		// admin's private custom framework the standard user cannot reach.
		const adminFrameworkRes = await app.request("/api/frameworks", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ name: `bun-test-admin-framework-${suffix}` }),
		});
		const adminFramework = (await adminFrameworkRes.json()) as { id: number };
		createdFrameworkIds.push(adminFramework.id);

		const res = await app.request(
			`/api/mitigations/${createdMitigationIds[0]}`,
			{
				method: "PUT",
				headers: authHeaders(standardToken),
				body: JSON.stringify({ framework_id: adminFramework.id }),
			},
		);
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "You cannot move mitigations to this framework",
		});
	});

	test("DELETE /mitigations/:id as owner -> 204", async () => {
		const del = await app.request(
			`/api/mitigations/${createdMitigationIds[0]}`,
			{ method: "DELETE", headers: authHeaders(standardToken) },
		);
		expect(del.status).toBe(204);
		createdMitigationIds.length = 0;
	});

	test("DELETE /frameworks/:id cascades its threats/mitigations (ORM cascade replicated)", async () => {
		// Create a throwaway framework with one threat and one mitigation, then
		// delete the framework and confirm both children are gone too — this is
		// the SQLAlchemy `cascade="all, delete-orphan"` behavior that has no DB
		// FK backing it (see frameworks.ts delete handler's comment).
		const fwRes = await app.request("/api/frameworks", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({ name: `bun-test-cascade-framework-${suffix}` }),
		});
		const fw = (await fwRes.json()) as { id: number };

		const threatRes = await app.request("/api/threats", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({ name: "cascade threat", framework_id: fw.id }),
		});
		const threat = (await threatRes.json()) as { id: number };

		const mitigationRes = await app.request("/api/mitigations", {
			method: "POST",
			headers: authHeaders(standardToken),
			body: JSON.stringify({ name: "cascade mitigation", framework_id: fw.id }),
		});
		const mitigation = (await mitigationRes.json()) as { id: number };

		const del = await app.request(`/api/frameworks/${fw.id}`, {
			method: "DELETE",
			headers: authHeaders(standardToken),
		});
		expect(del.status).toBe(204);

		const getThreat = await app.request(`/api/threats/${threat.id}`, {
			headers: authHeaders(standardToken),
		});
		expect(getThreat.status).toBe(404);

		const getMitigation = await app.request(
			`/api/mitigations/${mitigation.id}`,
			{ headers: authHeaders(standardToken) },
		);
		expect(getMitigation.status).toBe(404);
	});

	test("role=admin but is_superuser=false CAN update+revert a standard threat (fixed: effectiveRole, not is_superuser)", async () => {
		const { prisma } = await import("../../src/database");
		// Any standard (non-custom), not-yet-modified threat other than the
		// two ids other tests in this file specifically depend on staying in
		// their own state (id 1 is modified+reverted elsewhere; id 2 must stay
		// never-modified for the "never-modified -> 400" revert test).
		const standardThreat = await prisma.threats.findFirstOrThrow({
			where: { is_custom: false, is_modified: false, id: { notIn: [1, 2] } },
		});
		const originalName = standardThreat.name;

		const updated = await app.request(`/api/threats/${standardThreat.id}`, {
			method: "PUT",
			headers: authHeaders(fakeAdminToken),
			body: JSON.stringify({ name: "temporarily renamed by fake-admin test" }),
		});
		expect(updated.status).toBe(200);

		const reverted = await app.request(
			`/api/threats/${standardThreat.id}/revert`,
			{ method: "POST", headers: authHeaders(fakeAdminToken) },
		);
		expect(reverted.status).toBe(200);
		const revertedBody = (await reverted.json()) as { name: string };
		expect(revertedBody.name).toBe(originalName);
	});

	test("role=admin but is_superuser=false CAN update+revert a standard mitigation (fixed: effectiveRole, not is_superuser)", async () => {
		const { prisma } = await import("../../src/database");
		const standardMitigation = await prisma.mitigations.findFirstOrThrow({
			where: { is_custom: false, is_modified: false },
		});
		const originalName = standardMitigation.name;

		const updated = await app.request(
			`/api/mitigations/${standardMitigation.id}`,
			{
				method: "PUT",
				headers: authHeaders(fakeAdminToken),
				body: JSON.stringify({
					name: "temporarily renamed by fake-admin test",
				}),
			},
		);
		expect(updated.status).toBe(200);

		const reverted = await app.request(
			`/api/mitigations/${standardMitigation.id}/revert`,
			{ method: "POST", headers: authHeaders(fakeAdminToken) },
		);
		expect(reverted.status).toBe(200);
		const revertedBody = (await reverted.json()) as { name: string };
		expect(revertedBody.name).toBe(originalName);
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	for (const id of createdMitigationIds) {
		await prisma.diagram_mitigations.deleteMany({
			where: { mitigation_id: id },
		});
		await prisma.mitigations.deleteMany({ where: { id } });
	}
	for (const id of createdThreatIds) {
		await prisma.diagram_threats.deleteMany({ where: { threat_id: id } });
		await prisma.threats.deleteMany({ where: { id } });
	}
	for (const id of createdFrameworkIds) {
		await prisma.threats.deleteMany({ where: { framework_id: id } });
		await prisma.mitigations.deleteMany({ where: { framework_id: id } });
		await prisma.models.deleteMany({ where: { framework_id: id } });
		await prisma.frameworks.deleteMany({ where: { id } });
	}
	for (const id of createdUserIds) {
		await prisma.users.deleteMany({ where: { id } });
	}
	await prisma.$disconnect();
});
