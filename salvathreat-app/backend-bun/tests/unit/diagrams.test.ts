/**
 * Real HTTP contract tests for diagrams, diagram-versions, diagram-threats
 * and diagram-mitigations, against the live app + shared Postgres database.
 * Uses the STRIDE framework (id=1) and its seeded threats/mitigations
 * (already populated by the Python backend's startup seed) as fixtures.
 * Creates and deletes its own product/diagram/model; does not touch other data.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";

let token: string;
let productId: number;
let diagramId: number;
let modelId: number;

async function authed(path: string, init: RequestInit = {}) {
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
	({ access_token: token } = (await loginRes.json()) as {
		access_token: string;
	});

	const productRes = await authed("/api/products", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ name: "bun-test-diagrams-product" }),
	});
	({ id: productId } = (await productRes.json()) as { id: number });

	const diagramRes = await authed("/api/diagrams", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			name: "bun-test-diagram",
			product_id: productId,
			diagram_data: {
				nodes: [{ id: "n1", data: { label: "Web App" } }],
				edges: [],
			},
		}),
	});
	expect(diagramRes.status).toBe(201);
	({ id: diagramId } = (await diagramRes.json()) as { id: number });

	// No /api/models router yet in this pass — create the threat-model instance directly.
	const model = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: 1,
			name: "STRIDE model",
			created_by: 1,
		},
	});
	modelId = model.id;
});

afterAll(async () => {
	// `diagrams -> products` (and `models`/`diagram_threats`/`diagram_mitigations`
	// -> `diagrams`) are NoAction FKs, not cascade — a plain `products.delete()`
	// fails silently under `.catch(() => {})` and leaks rows. Delete bottom-up.
	// (Found live: two orphaned "bun-test-diagrams-product" rows survived
	// earlier runs of this exact file before this fix.)
	await prisma.diagram_mitigations
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagram_threats
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.models
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagrams
		.deleteMany({ where: { product_id: productId } })
		.catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
});

describe("diagrams", () => {
	test("get by id -> 200, can_edit true", async () => {
		const res = await authed(`/api/diagrams/${diagramId}`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			can_edit: boolean;
			current_version: number;
		};
		expect(body.can_edit).toBe(true);
		expect(body.current_version).toBe(0);
	});

	test("list filtered by product_id includes our diagram", async () => {
		const res = await authed(`/api/diagrams?product_id=${productId}`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number }[];
		expect(body.some((d) => d.id === diagramId)).toBe(true);
	});

	test("update with version_comment creates a version and bumps current_version", async () => {
		const res = await authed(`/api/diagrams/${diagramId}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				description: "v1 description",
				version_comment: "manual snapshot",
			}),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			current_version: number;
			description: string;
		};
		expect(body.description).toBe("v1 description");
		expect(body.current_version).toBe(1);
	});
});

describe("diagram-threats", () => {
	let diagramThreatId: number;

	test("create -> 201 with computed risk score", async () => {
		const res = await authed("/api/diagram-threats", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				diagram_id: diagramId,
				model_id: modelId,
				threat_id: 1,
				element_id: "n1",
				element_type: "process",
				likelihood: 4,
				impact: 5,
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			risk_score: number;
			severity: string;
		};
		expect(body.risk_score).toBe(20);
		expect(body.severity).toBe("critical");
		diagramThreatId = body.id;
	});

	test("duplicate attach on same element -> 400", async () => {
		const res = await authed("/api/diagram-threats", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				diagram_id: diagramId,
				model_id: modelId,
				threat_id: 1,
				element_id: "n1",
				element_type: "process",
			}),
		});
		expect(res.status).toBe(400);
	});

	test("list with details embeds threat name", async () => {
		const res = await authed(`/api/diagram-threats?diagram_id=${diagramId}`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			id: number;
			threat: { name: string };
		}[];
		const found = body.find((t) => t.id === diagramThreatId);
		expect(found?.threat.name).toBe("Credential Theft via Phishing");
	});

	test("update likelihood recalculates risk score", async () => {
		const res = await authed(`/api/diagram-threats/${diagramThreatId}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ likelihood: 1 }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { risk_score: number; severity: string };
		expect(body.risk_score).toBe(5); // 1 * 5
		expect(body.severity).toBe("low");
	});

	test("status change to accepted sets accepted_at", async () => {
		const res = await authed(`/api/diagram-threats/${diagramThreatId}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ status: "accepted" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { status: string };
		expect(body.status).toBe("accepted");
		const row = await prisma.diagram_threats.findUniqueOrThrow({
			where: { id: diagramThreatId },
		});
		expect(row.accepted_at).not.toBeNull();
	});

	test("delete -> 204", async () => {
		const res = await authed(`/api/diagram-threats/${diagramThreatId}`, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
	});

	test("list returns more than the old 100-row default, and element_id filters server-side", async () => {
		// Regression test for a live incident: a diagram with 264 approved
		// threats spread across many elements showed "no threats" for one of
		// them in the per-element Inspector tab, because that tab fetched only
		// `diagram_id` (no `element_id`) and relied on the endpoint returning
		// everything to filter client-side — but the endpoint silently capped
		// at 100 rows by default, so on a large diagram, whichever rows didn't
		// land in that first page were invisible no matter which element they
		// belonged to.
		// STRIDE (this test's model's framework) only seeds ~48 threats — not
		// enough distinct ids to push a SINGLE element past 100 rows on its
		// own (each model+threat+element triple must be unique) — so the
		// >100 diagram total comes from spreading the same real ids across 3
		// elements instead, with `targetElement` still getting a clean,
		// exactly-known set to assert on.
		const threatsRes = await authed("/api/threats?framework_id=1");
		const threatIds = ((await threatsRes.json()) as { id: number }[]).map(
			(t) => t.id,
		);
		expect(threatIds.length).toBeGreaterThan(30); // sanity: enough ids to make the point

		const targetElement = "bun-test-many-threats-el";
		const otherElements = [
			"bun-test-many-threats-other-el-1",
			"bun-test-many-threats-other-el-2",
		];
		const created: number[] = [];
		for (const elementId of [targetElement, ...otherElements]) {
			for (const threatId of threatIds) {
				const res = await authed("/api/diagram-threats", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						diagram_id: diagramId,
						model_id: modelId,
						threat_id: threatId,
						element_id: elementId,
						element_type: "process",
					}),
				});
				expect(res.status).toBe(201);
				created.push(((await res.json()) as { id: number }).id);
			}
		}

		try {
			const all = await authed(`/api/diagram-threats?diagram_id=${diagramId}`);
			const allBody = (await all.json()) as { element_id: string }[];
			expect(allBody.length).toBeGreaterThan(100);

			// Now that the default limit is raised, even the "fetch
			// everything, filter client-side" pattern the Inspector used
			// gets the complete, correct set back — not silently truncated.
			const matchingClientSide = allBody.filter(
				(t) => t.element_id === targetElement,
			);
			expect(matchingClientSide.length).toBe(threatIds.length);

			// The actual fix: pass element_id and let the server filter — an
			// exact, small result regardless of how many other rows the
			// diagram has, and the right thing to use going forward.
			const filtered = await authed(
				`/api/diagram-threats?diagram_id=${diagramId}&element_id=${targetElement}`,
			);
			const filteredBody = (await filtered.json()) as { element_id: string }[];
			expect(filteredBody).toHaveLength(threatIds.length);
			expect(filteredBody.every((t) => t.element_id === targetElement)).toBe(
				true,
			);
		} finally {
			await prisma.diagram_threats.deleteMany({
				where: { id: { in: created } },
			});
		}
	});
});

describe("diagram-mitigations", () => {
	let diagramMitigationId: number;

	test("create -> 201", async () => {
		const res = await authed("/api/diagram-mitigations", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				diagram_id: diagramId,
				model_id: modelId,
				mitigation_id: 1,
				element_id: "n1",
				element_type: "process",
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: number; status: string };
		expect(body.status).toBe("proposed");
		diagramMitigationId = body.id;
	});

	test("list with details embeds mitigation name", async () => {
		const res = await authed(
			`/api/diagram-mitigations?diagram_id=${diagramId}`,
		);
		const body = (await res.json()) as {
			id: number;
			mitigation: { name: string };
		}[];
		const found = body.find((m) => m.id === diagramMitigationId);
		expect(found?.mitigation.name).toBe("Multi-Factor Authentication (MFA)");
	});

	test("update status -> 200", async () => {
		const res = await authed(
			`/api/diagram-mitigations/${diagramMitigationId}`,
			{
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ status: "implemented" }),
			},
		);
		expect(res.status).toBe(200);
		expect(((await res.json()) as { status: string }).status).toBe(
			"implemented",
		);
	});

	test("delete -> 204", async () => {
		const res = await authed(
			`/api/diagram-mitigations/${diagramMitigationId}`,
			{ method: "DELETE" },
		);
		expect(res.status).toBe(204);
	});
});

describe("diagram-versions", () => {
	test("list versions descending, at least the one auto-created earlier", async () => {
		const res = await authed(`/api/diagram-versions/${diagramId}/versions`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { version_number: number }[];
		expect(body.length).toBeGreaterThanOrEqual(1);
		expect(body[0]!.version_number).toBe(
			Math.max(...body.map((v) => v.version_number)),
		);
	});

	test("get specific version -> 200 with threat_versions snapshot", async () => {
		const res = await authed(`/api/diagram-versions/${diagramId}/versions/1`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { version_number: number };
		expect(body.version_number).toBe(1);
	});

	test("manual create -> 201, bumps current_version further", async () => {
		const res = await authed(`/api/diagram-versions/${diagramId}/versions`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ comment: "manual v2" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { version_number: number };
		expect(body.version_number).toBe(2);
	});

	test("compare versions 1 and 2", async () => {
		const res = await authed(
			`/api/diagram-versions/${diagramId}/versions/compare?from_version=1&to_version=2`,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			from_version: number;
			to_version: number;
		};
		expect(body.from_version).toBe(1);
		expect(body.to_version).toBe(2);
	});

	test("restore version 1 -> creates version 3 with restored data", async () => {
		const res = await authed(
			`/api/diagram-versions/${diagramId}/versions/1/restore`,
			{ method: "POST" },
		);
		// Python's restore_version has no explicit status_code, so FastAPI defaults to 200 (unlike create_version, which is 201).
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			version_number: number;
			comment: string;
		};
		expect(body.version_number).toBe(3);
		expect(body.comment).toContain("Restored from version 1");
	});

	test("nonexistent version -> 404", async () => {
		const res = await authed(`/api/diagram-versions/${diagramId}/versions/999`);
		expect(res.status).toBe(404);
	});
});
