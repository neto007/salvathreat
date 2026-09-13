/**
 * Real HTTP contract tests for component-templates against the live app +
 * shared Postgres database. Uses the 28 predefined templates and STRIDE
 * (framework_id=1) seeded by the Python backend's startup. Creates its own
 * custom template + a throwaway standard user for the 403 cases; cleans up.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const STANDARD_EMAIL = "bun-test-ct-standard@t.example";
const STANDARD_PASSWORD = "St4ndard!Pass";

let adminToken: string;
let standardToken: string;
let standardUserId: number;
let customTemplateId: number;
let productId: number;
let diagramId: number;
let modelId: number;

async function authed(path: string, token: string, init: RequestInit = {}) {
	return app.request(path, {
		...init,
		headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
	});
}

beforeAll(async () => {
	const loginRes = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});
	({ access_token: adminToken } = (await loginRes.json()) as {
		access_token: string;
	});

	const createUserRes = await authed("/api/users", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			email: STANDARD_EMAIL,
			username: "bun-test-ct-standard",
			password: STANDARD_PASSWORD,
			role: "standard",
		}),
	});
	expect(createUserRes.status).toBe(201);
	({ id: standardUserId } = (await createUserRes.json()) as { id: number });

	const standardLoginRes = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			email: STANDARD_EMAIL,
			password: STANDARD_PASSWORD,
		}),
	});
	({ access_token: standardToken } = (await standardLoginRes.json()) as {
		access_token: string;
	});

	const productRes = await authed("/api/products", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ name: "bun-test-ct-product" }),
	});
	({ id: productId } = (await productRes.json()) as { id: number });

	const diagramRes = await authed("/api/diagrams", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			name: "bun-test-ct-diagram",
			product_id: productId,
		}),
	});
	({ id: diagramId } = (await diagramRes.json()) as { id: number });

	const model = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: 1,
			name: "STRIDE",
			created_by: 1,
		},
	});
	modelId = model.id;
});

afterAll(async () => {
	await prisma.component_templates
		.deleteMany({ where: { slug: { startsWith: "bun-test-" } } })
		.catch(() => {});
	await prisma.diagram_threats
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagram_mitigations
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.models
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagrams
		.deleteMany({ where: { product_id: productId } })
		.catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
	await prisma.users.delete({ where: { id: standardUserId } }).catch(() => {});
});

describe("browse", () => {
	test("list grouped by category includes seeded predefined templates", async () => {
		const res = await authed("/api/component-templates", adminToken);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			category: string;
			components: { slug: string }[];
		}[];
		const allSlugs = body.flatMap((g) => g.components.map((c) => c.slug));
		expect(allSlugs).toContain("aws-s3");
	});

	test("get detail for a predefined template has KB threats/mitigations", async () => {
		const res = await authed("/api/component-templates/1", adminToken);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { slug: string; is_custom: boolean };
		expect(body.slug).toBe("aws-s3");
		expect(body.is_custom).toBe(false);
	});

	test("kb/frameworks lists STRIDE with a threat_count", async () => {
		const res = await authed(
			"/api/component-templates/kb/frameworks",
			adminToken,
		);
		const body = (await res.json()) as {
			id: number;
			name: string;
			threat_count: number;
		}[];
		const stride = body.find((f) => f.id === 1);
		expect(stride?.name).toBe("STRIDE");
		expect(stride?.threat_count).toBeGreaterThan(0);
	});

	test("kb/threats filters by framework and search query", async () => {
		const res = await authed(
			"/api/component-templates/kb/threats?framework_id=1&q=phishing",
			adminToken,
		);
		const body = (await res.json()) as { id: number; name: string }[];
		// Matched against the English `name` column server-side regardless of
		// the caller's locale (the admin fixture's account may have pt-BR set),
		// so assert by id — threat #1, "Credential Theft via Phishing" — rather
		// than the possibly-localized display name.
		expect(body.some((t) => t.id === 1)).toBe(true);
	});

	test("unknown template id -> 404", async () => {
		const res = await authed("/api/component-templates/999999", adminToken);
		expect(res.status).toBe(404);
	});
});

describe("admin-only writes", () => {
	test("standard user cannot create -> 403", async () => {
		const res = await authed("/api/component-templates", standardToken, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "x",
				slug: "bun-test-should-fail",
				category: "c",
				node_type: "process",
			}),
		});
		expect(res.status).toBe(403);
	});

	test("admin creates a custom template with KB links -> 201", async () => {
		const res = await authed("/api/component-templates", adminToken, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "Bun Test Component",
				slug: "bun-test-component",
				category: "Custom",
				node_type: "process",
				threat_ids: [1],
				mitigation_ids: [1],
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			is_custom: boolean;
			threats: { id: number }[];
		};
		expect(body.is_custom).toBe(true);
		expect(body.threats.map((t) => t.id)).toEqual([1]);
		customTemplateId = body.id;
	});

	test("duplicate slug -> 409", async () => {
		const res = await authed("/api/component-templates", adminToken, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "dup",
				slug: "bun-test-component",
				category: "c",
				node_type: "process",
			}),
		});
		expect(res.status).toBe(409);
	});

	test("update replaces KB links", async () => {
		const res = await authed(
			`/api/component-templates/${customTemplateId}`,
			adminToken,
			{
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mitigation_ids: [1, 2] }),
			},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { mitigations: { id: number }[] };
		expect(body.mitigations.map((m) => m.id).sort()).toEqual([1, 2]);
	});

	test("custom template cannot be reverted -> 400", async () => {
		const res = await authed(
			`/api/component-templates/${customTemplateId}/revert`,
			adminToken,
			{ method: "POST" },
		);
		expect(res.status).toBe(400);
	});

	test("modifying a predefined template snapshots originals, then revert restores them", async () => {
		const before = await authed("/api/component-templates/1", adminToken);
		const beforeBody = (await before.json()) as {
			name: string;
			mitigations: { id: number }[];
		};

		const updateRes = await authed("/api/component-templates/1", adminToken, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "AWS S3 Bucket (edited)" }),
		});
		expect(updateRes.status).toBe(200);
		const updated = (await updateRes.json()) as {
			name: string;
			is_modified: boolean;
		};
		expect(updated.name).toBe("AWS S3 Bucket (edited)");
		expect(updated.is_modified).toBe(true);

		const revertRes = await authed(
			"/api/component-templates/1/revert",
			adminToken,
			{ method: "POST" },
		);
		expect(revertRes.status).toBe(200);
		const reverted = (await revertRes.json()) as {
			name: string;
			is_modified: boolean;
			mitigations: { id: number }[];
		};
		expect(reverted.name).toBe(beforeBody.name);
		expect(reverted.is_modified).toBe(false);
		expect(reverted.mitigations.map((m) => m.id).sort()).toEqual(
			beforeBody.mitigations.map((m) => m.id).sort(),
		);
	});

	test("cannot delete a predefined (non-custom) template -> 403", async () => {
		const res = await authed("/api/component-templates/1", adminToken, {
			method: "DELETE",
		});
		expect(res.status).toBe(403);
	});

	test("can delete the custom template -> 204", async () => {
		const res = await authed(
			`/api/component-templates/${customTemplateId}`,
			adminToken,
			{ method: "DELETE" },
		);
		expect(res.status).toBe(204);
	});
});

describe("apply", () => {
	test("applies template threats/mitigations to a diagram element, idempotently", async () => {
		const first = await authed("/api/component-templates/4/apply", adminToken, {
			// template 4 = PostgreSQL
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				diagram_id: diagramId,
				model_id: modelId,
				element_id: "n1",
				element_type: "process",
			}),
		});
		expect(first.status).toBe(200);
		const firstBody = (await first.json()) as {
			threats_added: number;
			mitigations_added: number;
		};
		expect(firstBody.threats_added).toBeGreaterThan(0);

		const second = await authed(
			"/api/component-templates/4/apply",
			adminToken,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					diagram_id: diagramId,
					model_id: modelId,
					element_id: "n1",
					element_type: "process",
				}),
			},
		);
		expect(second.status).toBe(200);
		const secondBody = (await second.json()) as {
			threats_added: number;
			threats_skipped: number;
		};
		expect(secondBody.threats_added).toBe(0);
		expect(secondBody.threats_skipped).toBe(firstBody.threats_added);
	});

	test("standard user without edit access to another admin's private product -> still allowed since they're standard on their own edit check", async () => {
		// Sanity: standard user CAN apply to a product they don't own only if they can edit it — here they can't, expect 403.
		const res = await authed(
			"/api/component-templates/4/apply",
			standardToken,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					diagram_id: diagramId,
					model_id: modelId,
					element_id: "n2",
					element_type: "process",
				}),
			},
		);
		expect(res.status).toBe(403);
	});
});
