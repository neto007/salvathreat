/**
 * Contract tests for `backend/app/routers/approvals.py` and
 * `backend/app/routers/audit.py`'s ports (`src/routers/approvals.ts`,
 * `src/routers/audit.ts`). Real HTTP requests against a throwaway Hono app
 * + the shared Postgres DB. Builds a full fixture chain (product ->
 * framework -> threat -> diagram -> model -> diagram_threat ->
 * audit_event) tagged `bun-test-`, all torn down in `afterAll`. A
 * temporary non-admin user is created directly via Prisma (no
 * register/invite endpoint is ported yet) to exercise permission checks,
 * and is deleted afterward.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getPasswordHash } from "../../src/auth/password";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { approvalsRouter } from "../../src/routers/approvals";
import { auditRouter } from "../../src/routers/audit";
import { authRouter } from "../../src/routers/auth";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/approvals", approvalsRouter);
app.route("/api/audit", auditRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const ADMIN_ID = 1;

async function login(email: string, password: string) {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, password }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

let adminToken: string;
let standardToken: string;
let standardUserId: number;

let productId: number;
let frameworkId: number;
let threatId: number;
let diagramId: number;
let modelId: number;
let diagramThreatId: number;
let auditEventId: number;

beforeAll(async () => {
	const { prisma } = await import("../../src/database");
	const suffix = Date.now();

	adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);

	const hashed = await getPasswordHash("bun-test-Passw0rd!");
	const standardUser = await prisma.users.create({
		data: {
			email: `bun-test-approvals-${suffix}@example.com`,
			username: `bun-test-approvals-${suffix}`,
			hashed_password: hashed,
			full_name: "Bun Test Approvals User",
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	standardUserId = standardUser.id;
	standardToken = await login(standardUser.email, "bun-test-Passw0rd!");

	const product = await prisma.products.create({
		data: {
			name: `bun-test-approvals-product-${suffix}`,
			user_id: ADMIN_ID,
			is_public: false,
		},
	});
	productId = product.id;

	const framework = await prisma.frameworks.create({
		data: {
			name: `bun-test-approvals-framework-${suffix}`,
			is_custom: true,
			user_id: ADMIN_ID,
		},
	});
	frameworkId = framework.id;

	const threat = await prisma.threats.create({
		data: {
			framework_id: frameworkId,
			name: "bun-test-approvals-threat",
			category: "Spoofing",
			is_custom: true,
			user_id: ADMIN_ID,
		},
	});
	threatId = threat.id;

	const diagram = await prisma.diagrams.create({
		data: {
			product_id: productId,
			name: "bun-test-approvals-diagram",
			created_by: ADMIN_ID,
		},
	});
	diagramId = diagram.id;

	const model = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: frameworkId,
			name: "bun-test-approvals-model",
		},
	});
	modelId = model.id;

	const diagramThreat = await prisma.diagram_threats.create({
		data: {
			diagram_id: diagramId,
			threat_id: threatId,
			model_id: modelId,
			element_id: "bun-test-element-1",
			element_type: "process",
			status: "accepted",
			acceptance_approver_id: standardUserId,
			accepted_at: new Date(),
			acceptance_justification: "bun-test justification",
		},
	});
	diagramThreatId = diagramThreat.id;

	const auditEvent = await prisma.audit_events.create({
		data: {
			product_id: productId,
			diagram_id: diagramId,
			user_id: ADMIN_ID,
			action: "threat_accepted",
			entity_type: "threat",
			entity_name: "bun-test-approvals-threat",
			details: { diagram_threat_id: diagramThreat.id },
		},
	});
	auditEventId = auditEvent.id;
});

describe("approvals router", () => {
	test("missing bearer -> 401", async () => {
		const res = await app.request("/api/approvals/my");
		expect(res.status).toBe(401);
	});

	test("GET /my for the assigned approver returns the accepted threat, key order matches Python dict", async () => {
		const res = await app.request("/api/approvals/my", {
			headers: { authorization: `Bearer ${standardToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>[];
		const mine = body.filter(
			(item) => item.diagram_threat_id === diagramThreatId,
		);
		expect(mine.length).toBe(1);
		const item = mine[0]!;
		expect(Object.keys(item)).toEqual([
			"id",
			"diagram_threat_id",
			"threat_name",
			"category",
			"element_id",
			"diagram_id",
			"diagram_name",
			"product_id",
			"product_name",
			"accepted_by_name",
			"accepted_at",
			"acceptance_justification",
			"acceptance_review_date",
			"acceptance_review_status",
			"acceptance_review_note",
			"acceptance_reviewed_at",
		]);
		expect(item.threat_name).toBe("bun-test-approvals-threat");
		expect(item.category).toBe("Spoofing");
		expect(item.element_id).toBe("bun-test-element-1");
		expect(item.diagram_id).toBe(diagramId);
		expect(item.diagram_name).toBe("bun-test-approvals-diagram");
		expect(item.product_id).toBe(productId);
		expect(item.product_name).toContain("bun-test-approvals-product");
		// Resolved via the audit log's `threat_accepted` event, by full_name.
		expect(item.accepted_by_name).toBe("Admin User");
		expect(item.acceptance_justification).toBe("bun-test justification");
		expect(item.acceptance_review_status).toBeNull();
	});

	test("GET /my for a user with no assigned approvals returns none of the fixture's items", async () => {
		const res = await app.request("/api/approvals/my", {
			headers: { authorization: `Bearer ${adminToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>[];
		expect(
			body.some((item) => item.diagram_threat_id === diagramThreatId),
		).toBe(false);
	});

	test("GET /my/count reflects the pending (unreviewed) approval", async () => {
		const res = await app.request("/api/approvals/my/count", {
			headers: { authorization: `Bearer ${standardToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { count: number };
		expect(body.count).toBeGreaterThanOrEqual(1);
	});
});

describe("audit router", () => {
	test("missing bearer -> 401", async () => {
		const res = await app.request(`/api/audit/products/${productId}`);
		expect(res.status).toBe(401);
	});

	test("unknown product -> 404", async () => {
		const res = await app.request("/api/audit/products/999999999", {
			headers: { authorization: `Bearer ${adminToken}` },
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Product not found" });
	});

	test("non-collaborator, non-owner, non-admin -> 403 on a private product", async () => {
		const res = await app.request(`/api/audit/products/${productId}`, {
			headers: { authorization: `Bearer ${standardToken}` },
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Not authorized to access this product",
		});
	});

	test("owner (admin) sees the audit event, field order matches AuditEventRead, user_name is the username", async () => {
		const res = await app.request(`/api/audit/products/${productId}`, {
			headers: { authorization: `Bearer ${adminToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>[];
		const event = body.find((e) => e.id === auditEventId);
		expect(event).toBeDefined();
		expect(Object.keys(event!)).toEqual([
			"id",
			"action",
			"entity_type",
			"entity_name",
			"details",
			"diagram_id",
			"user_name",
			"user_email",
			"created_at",
		]);
		expect(event!.action).toBe("threat_accepted");
		expect(event!.entity_type).toBe("threat");
		expect(event!.user_name).toBe("admin"); // username, not full_name
		expect(event!.user_email).toBe(ADMIN_EMAIL);
		expect(event!.details).toEqual({ diagram_threat_id: diagramThreatId });
	});

	test("GET /global requires admin -> 403 for standard user", async () => {
		const res = await app.request("/api/audit/global", {
			headers: { authorization: `Bearer ${standardToken}` },
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Admin role required for this action",
		});
	});

	test("GET /global as admin includes the event with product_name merged into details", async () => {
		const res = await app.request("/api/audit/global?limit=500", {
			headers: { authorization: `Bearer ${adminToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>[];
		const event = body.find((e) => e.id === auditEventId);
		expect(event).toBeDefined();
		expect(event!.details).toMatchObject({
			diagram_threat_id: diagramThreatId,
			product_name: expect.stringContaining("bun-test-approvals-product"),
		});
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	await prisma.audit_events.deleteMany({ where: { id: auditEventId } });
	await prisma.diagram_threats.deleteMany({ where: { id: diagramThreatId } });
	await prisma.models.deleteMany({ where: { id: modelId } });
	await prisma.diagrams.deleteMany({ where: { id: diagramId } });
	await prisma.threats.deleteMany({ where: { id: threatId } });
	await prisma.frameworks.deleteMany({ where: { id: frameworkId } });
	await prisma.products.deleteMany({ where: { id: productId } });
	await prisma.users.deleteMany({ where: { id: standardUserId } });
	await prisma.$disconnect();
});
