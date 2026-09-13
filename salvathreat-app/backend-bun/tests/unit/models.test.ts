/**
 * Contract tests for the port of `backend/app/routers/models.py`
 * (`src/routers/models.ts`) — the "threat model instance" table (`models`),
 * not an AI model. Real HTTP requests against a throwaway Hono app instance
 * + the shared Postgres DB, same pattern as `knowledge-base.test.ts`.
 *
 * This router used to have NO ownership/role checks at all beyond being
 * logged in (docs/bun-migration-findings.md #17) — fixed to gate the same
 * way `diagram_threats.ts`/`diagram_mitigations.ts` do (`requireStandardOrAdmin`
 * for writes, `canAccessProduct`/`canEditProduct` against the model's
 * diagram's product, `requireAdmin` for the "list all" endpoint). The
 * existing tests below all use `adminToken`, which owns every fixture here
 * regardless of the fix; the dedicated tests further down using a
 * `strangerToken`/`readOnlyToken` with no relationship to the fixture
 * product are the actual regression coverage for the fix.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getPasswordHash } from "../../src/auth/password";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { modelsRouter } from "../../src/routers/models";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/models", modelsRouter);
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
let adminToken: string;
let productId: number;
let diagramId: number;
let secondFrameworkId: number;
const createdModelIds: number[] = [];
let strangerUserId: number;
let strangerToken: string;
let readOnlyUserId: number;
let readOnlyToken: string;

describe("models router (shared DB — cleans up after itself)", () => {
	test("setup: login as admin, create a product+diagram fixture directly via Prisma", async () => {
		adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		expect(adminToken).toBeTruthy();

		const { prisma } = await import("../../src/database");
		const product = await prisma.products.create({
			data: { name: `bun-test-models-product-${suffix}`, user_id: 1 },
		});
		productId = product.id;
		const diagram = await prisma.diagrams.create({
			data: {
				product_id: productId,
				name: `bun-test-models-diagram-${suffix}`,
			},
		});
		diagramId = diagram.id;

		// A second framework so the "already exists for this diagram" check
		// (scoped per diagram+framework pair) has room to be exercised twice.
		const secondFramework = await prisma.frameworks.create({
			data: {
				name: `bun-test-models-framework-${suffix}`,
				is_custom: true,
				user_id: 1,
			},
		});
		secondFrameworkId = secondFramework.id;
	});

	test("POST /models with a nonexistent diagram -> 404 Diagram not found", async () => {
		const res = await app.request("/api/models", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				name: "x",
				diagram_id: 999999999,
				framework_id: 1,
			}),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Diagram not found" });
	});

	test("POST /models with a nonexistent framework -> 404 Framework not found", async () => {
		const res = await app.request("/api/models", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				name: "x",
				diagram_id: diagramId,
				framework_id: 999999999,
			}),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Framework not found" });
	});

	test("POST /models -> 201, field order matches ModelWithFramework, status defaults to in_progress", async () => {
		const res = await app.request("/api/models", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				name: "STRIDE analysis",
				description: "test model",
				diagram_id: diagramId,
				framework_id: 1, // STRIDE
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			status: string;
			framework_name: string;
			threat_count: number;
			mitigation_count: number;
		};
		expect(Object.keys(body)).toEqual([
			"name",
			"description",
			"id",
			"diagram_id",
			"framework_id",
			"status",
			"created_by",
			"created_at",
			"completed_at",
			"framework_name",
			"threat_count",
			"mitigation_count",
		]);
		expect(body.status).toBe("in_progress");
		expect(body.framework_name).toBe("STRIDE");
		expect(body.threat_count).toBe(0);
		expect(body.mitigation_count).toBe(0);
		createdModelIds.push(body.id);
	});

	test("POST /models duplicate diagram/framework pair -> 400", async () => {
		const res = await app.request("/api/models", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				name: "duplicate",
				diagram_id: diagramId,
				framework_id: 1,
			}),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "A STRIDE model already exists for this diagram",
		});
	});

	test("GET /models/:id -> 200", async () => {
		const res = await app.request(`/api/models/${createdModelIds[0]}`, {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(200);
	});

	test("GET /models/:id nonexistent -> 404 Model not found", async () => {
		const res = await app.request("/api/models/999999999", {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Model not found" });
	});

	test("GET /models/diagram/:diagramId -> 200, lists this diagram's models", async () => {
		const res = await app.request(`/api/models/diagram/${diagramId}`, {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number }[];
		expect(body.map((m) => m.id)).toContain(createdModelIds[0]!);
	});

	test("GET /models/diagram/:diagramId nonexistent -> 404 Diagram not found", async () => {
		const res = await app.request("/api/models/diagram/999999999", {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Diagram not found" });
	});

	test("PUT /models/:id sets completed_at automatically when status -> completed", async () => {
		const res = await app.request(`/api/models/${createdModelIds[0]}`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ status: "completed" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			status: string;
			completed_at: string | null;
		};
		expect(body.status).toBe("completed");
		expect(body.completed_at).not.toBeNull();
	});

	test("PUT /models/:id with explicit completed_at overrides the auto-set value", async () => {
		const explicit = "2020-01-01T00:00:00.000Z";
		const res = await app.request(`/api/models/${createdModelIds[0]}`, {
			method: "PUT",
			headers: authHeaders(adminToken),
			body: JSON.stringify({ completed_at: explicit }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { completed_at: string };
		expect(new Date(body.completed_at).getTime()).toBe(
			new Date(explicit).getTime(),
		);
	});

	test("second model for the same diagram under a different framework -> 201", async () => {
		const res = await app.request("/api/models", {
			method: "POST",
			headers: authHeaders(adminToken),
			body: JSON.stringify({
				name: "second model",
				diagram_id: diagramId,
				framework_id: secondFrameworkId,
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: number };
		createdModelIds.push(body.id);
	});

	test("GET /models (list all) -> 200, includes both created models", async () => {
		const res = await app.request("/api/models", {
			headers: authHeaders(adminToken),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number }[];
		const ids = body.map((m) => m.id);
		expect(ids).toContain(createdModelIds[0]!);
		expect(ids).toContain(createdModelIds[1]!);
	});

	test("setup: create a stranger (no relationship to the fixture product) and a read_only user", async () => {
		const { prisma } = await import("../../src/database");
		const hashed = await getPasswordHash(TEST_PASSWORD);

		const stranger = await prisma.users.create({
			data: {
				email: `bun-test-models-stranger-${suffix}@example.com`,
				username: `bun-test-models-stranger-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Models Stranger",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		strangerUserId = stranger.id;
		strangerToken = await login(stranger.email, TEST_PASSWORD);

		const readOnly = await prisma.users.create({
			data: {
				email: `bun-test-models-readonly-${suffix}@example.com`,
				username: `bun-test-models-readonly-${suffix}`,
				hashed_password: hashed,
				full_name: "Bun Test Models Read Only",
				is_active: true,
				is_superuser: false,
				role: "read_only",
			},
		});
		readOnlyUserId = readOnly.id;
		readOnlyToken = await login(readOnly.email, TEST_PASSWORD);
	});

	test("POST /models as read_only -> 403 (write access required)", async () => {
		const res = await app.request("/api/models", {
			method: "POST",
			headers: authHeaders(readOnlyToken),
			body: JSON.stringify({
				name: "should be rejected",
				diagram_id: diagramId,
				framework_id: secondFrameworkId,
			}),
		});
		expect(res.status).toBe(403);
	});

	test("POST /models as a standard stranger with no access to the product -> 403", async () => {
		const res = await app.request("/api/models", {
			method: "POST",
			headers: authHeaders(strangerToken),
			body: JSON.stringify({
				name: "should be rejected",
				diagram_id: diagramId,
				framework_id: 1,
			}),
		});
		expect(res.status).toBe(403);
	});

	test("GET /models/:id as a stranger with no access to the product -> 403", async () => {
		const res = await app.request(`/api/models/${createdModelIds[0]}`, {
			headers: authHeaders(strangerToken),
		});
		expect(res.status).toBe(403);
	});

	test("GET /models/diagram/:diagramId as a stranger -> 403", async () => {
		const res = await app.request(`/api/models/diagram/${diagramId}`, {
			headers: authHeaders(strangerToken),
		});
		expect(res.status).toBe(403);
	});

	test("PUT /models/:id as a stranger -> 403", async () => {
		const res = await app.request(`/api/models/${createdModelIds[0]}`, {
			method: "PUT",
			headers: authHeaders(strangerToken),
			body: JSON.stringify({ name: "hijacked" }),
		});
		expect(res.status).toBe(403);
	});

	test("DELETE /models/:id as a stranger -> 403", async () => {
		const res = await app.request(`/api/models/${createdModelIds[0]}`, {
			method: "DELETE",
			headers: authHeaders(strangerToken),
		});
		expect(res.status).toBe(403);
	});

	test("GET /models (list all) as a non-admin -> 403 (admin-only)", async () => {
		const res = await app.request("/api/models", {
			headers: authHeaders(strangerToken),
		});
		expect(res.status).toBe(403);
	});

	test("DELETE /models/:id as the owning admin -> 204, then 404", async () => {
		const id = createdModelIds.pop()!;
		const del = await app.request(`/api/models/${id}`, {
			method: "DELETE",
			headers: authHeaders(adminToken),
		});
		expect(del.status).toBe(204);

		const getAfter = await app.request(`/api/models/${id}`, {
			headers: authHeaders(adminToken),
		});
		expect(getAfter.status).toBe(404);
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	for (const id of createdModelIds) {
		await prisma.models.deleteMany({ where: { id } });
	}
	if (strangerUserId) {
		await prisma.users.deleteMany({ where: { id: strangerUserId } });
	}
	if (readOnlyUserId) {
		await prisma.users.deleteMany({ where: { id: readOnlyUserId } });
	}
	if (diagramId) await prisma.diagrams.deleteMany({ where: { id: diagramId } });
	if (productId) await prisma.products.deleteMany({ where: { id: productId } });
	if (secondFrameworkId) {
		await prisma.frameworks.deleteMany({ where: { id: secondFrameworkId } });
	}
	await prisma.$disconnect();
});
