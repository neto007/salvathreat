/**
 * Regression test: `DELETE /products/:id` used to fail with a 500
 * (`diagrams_product_id_fkey` FK violation) whenever the product still had
 * a diagram attached — `diagrams.product_id` is `onDelete: NoAction`, and
 * the handler tried a plain `prisma.products.delete()` with no explicit
 * cleanup. Confirmed live (see docs/bun-migration-plan history): every
 * existing test file avoids this by deleting diagrams manually in its own
 * `afterAll` before deleting the product, which is exactly why the real
 * HTTP endpoint's own bug went uncaught. Fixed to delete the product's
 * diagrams first — everything below a diagram (models, diagram_threats/
 * diagram_mitigations and their versions, ai_conversations/ai_messages,
 * diagram_versions) cascades for real at the DB level, so that's enough.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const STRIDE = 1;

let adminToken: string;
let productId: number;
let diagramId: number;
let modelId: number;
let diagramThreatId: number;
let diagramMitigationId: number;
let conversationId: number;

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
	adminToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);

	const product = await prisma.products.create({
		data: { name: "bun-test-product-delete-cascade", user_id: 1 },
	});
	productId = product.id;

	const diagram = await prisma.diagrams.create({
		data: {
			product_id: productId,
			name: "bun-test-product-delete-cascade-diagram",
			diagram_data: {
				nodes: [{ id: "el", data: { label: "Element", type: "process" } }],
				edges: [],
			},
		},
	});
	diagramId = diagram.id;

	const model = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: STRIDE,
			name: "STRIDE model",
			created_by: 1,
		},
	});
	modelId = model.id;

	const strideThreat = await prisma.threats.findFirstOrThrow({
		where: { framework_id: STRIDE, is_custom: false },
	});
	const diagramThreat = await prisma.diagram_threats.create({
		data: {
			diagram_id: diagramId,
			model_id: modelId,
			threat_id: strideThreat.id,
			element_id: "el",
			element_type: "process",
			status: "identified",
		},
	});
	diagramThreatId = diagramThreat.id;

	const strideMitigation = await prisma.mitigations.findFirstOrThrow({
		where: { framework_id: STRIDE, is_custom: false },
	});
	const diagramMitigation = await prisma.diagram_mitigations.create({
		data: {
			diagram_id: diagramId,
			model_id: modelId,
			mitigation_id: strideMitigation.id,
			element_id: "el",
			element_type: "process",
			status: "proposed",
		},
	});
	diagramMitigationId = diagramMitigation.id;

	const conversation = await prisma.ai_conversations.create({
		data: { diagram_id: diagramId, user_id: 1, title: "bun-test-cascade" },
	});
	conversationId = conversation.id;
	await prisma.ai_messages.create({
		data: {
			conversation_id: conversationId,
			role: "assistant",
			content: "test",
		},
	});
});

afterAll(async () => {
	// Best-effort: the test itself is expected to have already deleted
	// everything via the DELETE endpoint. This only cleans up if that
	// assertion failed partway through.
	await prisma.ai_messages
		.deleteMany({ where: { conversation_id: conversationId } })
		.catch(() => {});
	await prisma.ai_conversations
		.deleteMany({ where: { id: conversationId } })
		.catch(() => {});
	await prisma.diagram_threats
		.deleteMany({ where: { id: diagramThreatId } })
		.catch(() => {});
	await prisma.diagram_mitigations
		.deleteMany({ where: { id: diagramMitigationId } })
		.catch(() => {});
	await prisma.models.deleteMany({ where: { id: modelId } }).catch(() => {});
	await prisma.diagrams.deleteMany({ where: { id: diagramId } }).catch(() => {});
	await prisma.products.deleteMany({ where: { id: productId } }).catch(() => {});
});

describe("DELETE /products/:id cascades a fully-populated diagram instead of 500ing", () => {
	test("204, and every dependent row (diagram, model, threats, mitigations, AI conversation/messages) is gone", async () => {
		const res = await app.request(`/api/products/${productId}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${adminToken}` },
		});
		expect(res.status).toBe(204);

		expect(await prisma.products.findUnique({ where: { id: productId } })).toBeNull();
		expect(await prisma.diagrams.findUnique({ where: { id: diagramId } })).toBeNull();
		expect(await prisma.models.findUnique({ where: { id: modelId } })).toBeNull();
		expect(
			await prisma.diagram_threats.findUnique({ where: { id: diagramThreatId } }),
		).toBeNull();
		expect(
			await prisma.diagram_mitigations.findUnique({
				where: { id: diagramMitigationId },
			}),
		).toBeNull();
		expect(
			await prisma.ai_conversations.findUnique({ where: { id: conversationId } }),
		).toBeNull();
		expect(
			await prisma.ai_messages.findFirst({ where: { conversation_id: conversationId } }),
		).toBeNull();
	});
});
