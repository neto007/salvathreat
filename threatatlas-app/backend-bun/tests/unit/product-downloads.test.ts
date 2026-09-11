/**
 * Real HTTP contract tests for `product-downloads.ts` against the live app +
 * shared Postgres database. Uses STRIDE (framework_id=1) and its seeded
 * threats/mitigations (threat_id=2 "Session Hijacking", threat_id=3
 * "Man-in-the-Middle Attack", mitigation_id=1 "Multi-Factor Authentication
 * (MFA)" — same fixture IDs used to capture ground truth from the live
 * Python backend). Creates its own product/diagram/model/threats/mitigations;
 * cleans up bottom-up in `afterAll` (see docs/bun-migration-findings.md #12
 * for why `.catch(() => {})` alone on a top-level delete isn't enough).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const STANDARD_EMAIL = "bun-test-pd-standard@t.example";
const STANDARD_PASSWORD = "St4ndard!Pass";

let adminToken: string;
let standardToken: string;
let standardUserId: number;
let productId: number;
let diagramId: number;
let modelId: number;
let dt2Id: number;

// Product name deliberately has characters that must be sanitized in
// Content-Disposition filenames (space, colon, slash, exclamation).
const PRODUCT_NAME = "Bun Test: Acme/Payments!";
const EXPECTED_SLUG = "Bun_Test__Acme_Payments";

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
			username: "bun-test-pd-standard",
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
		body: JSON.stringify({
			name: PRODUCT_NAME,
			description: "Ground truth fixture",
			business_area: "Finance",
			owner_name: "Jane Doe",
			owner_email: "jane@example.com",
			repository_url: "https://git.example.com/acme",
			application_url: "https://app.example.com",
			confluence_url: "https://confluence.example.com/acme",
			status: "development",
		}),
	});
	expect(productRes.status).toBe(201);
	({ id: productId } = (await productRes.json()) as { id: number });

	const diagramRes = await authed("/api/diagrams", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			name: "Payments Flow",
			description: "Main flow",
			product_id: productId,
			diagram_data: {
				nodes: [
					{
						id: "n1",
						position: { x: 0, y: 0 },
						data: { label: "1. Web App", type: "process" },
					},
					{
						id: "n2",
						position: { x: 300, y: 0 },
						data: { label: "2. Database", type: "datastore" },
					},
					{
						id: "n3",
						position: { x: 600, y: 0 },
						data: { label: "3. External User", type: "external" },
					},
				],
				edges: [
					{ id: "e1", source: "n1", target: "n2", label: "1. SQL query" },
					{ id: "e2", source: "n3", target: "n1", label: "2. HTTP request" },
				],
			},
		}),
	});
	expect(diagramRes.status).toBe(201);
	({ id: diagramId } = (await diagramRes.json()) as { id: number });

	const modelRes = await authed("/api/models", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			diagram_id: diagramId,
			framework_id: 1,
			name: "STRIDE model",
		}),
	});
	expect(modelRes.status).toBe(201);
	({ id: modelId } = (await modelRes.json()) as { id: number });

	const dt1Res = await authed("/api/diagram-threats", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			diagram_id: diagramId,
			model_id: modelId,
			threat_id: 2,
			element_id: "n1",
			element_type: "process",
			status: "identified",
			likelihood: 5,
			impact: 5,
		}),
	});
	expect(dt1Res.status).toBe(201);

	const dt2Res = await authed("/api/diagram-threats", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			diagram_id: diagramId,
			model_id: modelId,
			threat_id: 3,
			element_id: "e1",
			element_type: "edge",
			status: "mitigated",
			likelihood: 2,
			impact: 3,
		}),
	});
	expect(dt2Res.status).toBe(201);
	({ id: dt2Id } = (await dt2Res.json()) as { id: number });

	const dm1Res = await authed("/api/diagram-mitigations", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			diagram_id: diagramId,
			model_id: modelId,
			mitigation_id: 1,
			threat_id: dt2Id,
			element_id: "e1",
			element_type: "edge",
			status: "implemented",
		}),
	});
	expect(dm1Res.status).toBe(201);

	const dm2Res = await authed("/api/diagram-mitigations", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			diagram_id: diagramId,
			model_id: modelId,
			mitigation_id: 1,
			element_id: "n2",
			element_type: "datastore",
			status: "proposed",
		}),
	});
	expect(dm2Res.status).toBe(201);
});

afterAll(async () => {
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
	await prisma.users.delete({ where: { id: standardUserId } }).catch(() => {});
});

describe("download/diagrams", () => {
	test("200, correct content-type/filename, full diagram_data round-trips", async () => {
		const res = await authed(
			`/api/products/${productId}/download/diagrams`,
			adminToken,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("application/json");
		expect(res.headers.get("content-disposition")).toBe(
			`attachment; filename="${EXPECTED_SLUG}-diagrams.json"`,
		);
		const body = (await res.json()) as {
			product: { name: string };
			diagrams: { name: string; data: { nodes: unknown[] } }[];
		};
		expect(body.product.name).toBe(PRODUCT_NAME);
		expect(body.diagrams).toHaveLength(1);
		expect(body.diagrams[0]?.name).toBe("Payments Flow");
		expect(body.diagrams[0]?.data.nodes).toHaveLength(3);
	});

	test("404 for nonexistent product", async () => {
		const res = await authed(
			"/api/products/999999999/download/diagrams",
			adminToken,
		);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Product not found" });
	});

	test("422 for non-integer product id", async () => {
		const res = await authed("/api/products/abc/download/diagrams", adminToken);
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			detail: { type: string; loc: string[] }[];
		};
		expect(body.detail[0]?.type).toBe("int_parsing");
		expect(body.detail[0]?.loc).toEqual(["path", "product_id"]);
	});

	test("403 for a user with no access to the product", async () => {
		const res = await authed(
			`/api/products/${productId}/download/diagrams`,
			standardToken,
		);
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Not authorized to access this product",
		});
	});
});

describe("download/threats-mitigations (CSV)", () => {
	test("200, correct content-type/filename, exact CSV shape", async () => {
		const res = await authed(
			`/api/products/${productId}/download/threats-mitigations`,
			adminToken,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/csv");
		expect(res.headers.get("content-disposition")).toBe(
			`attachment; filename="${EXPECTED_SLUG}-threats-mitigations.csv"`,
		);
		const text = await res.text();
		expect(text.startsWith("# Threats\n")).toBe(true);
		expect(text).toContain(
			"Diagram,Data Flow / Element,Threat,Category,Status,Severity,Risk Score,Description,Mitigations\r\n",
		);
		expect(text).toContain(
			"Payments Flow,1. Web App,Session Hijacking,Spoofing,identified,critical,25,",
		);
		expect(text).toContain("Multi-Factor Authentication (MFA) (implemented)");
		expect(text).toContain("\n# Mitigations\n");
		// Quoted field (description contains a comma) — QUOTE_MINIMAL semantics.
		expect(text).toContain(
			'"Implement MFA requiring multiple verification factors (password, OTP, biometrics) to prevent credential theft"',
		);
	});
});

describe("download/report (HTML)", () => {
	test("200, correct content-type/filename, contains rendered SVG + threat table", async () => {
		const res = await authed(
			`/api/products/${productId}/download/report`,
			adminToken,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/html");
		expect(res.headers.get("content-disposition")).toBe(
			`attachment; filename="${EXPECTED_SLUG}-report.html"`,
		);
		const html = await res.text();
		expect(html).toContain(
			"<title>Threat Model Report — Bun Test: Acme/Payments!</title>",
		);
		expect(html).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
		expect(html).toContain("Session Hijacking");
		expect(html).toContain("No mitigations");
		expect(html).toContain("✓ Multi-Factor Authentication (MFA) (implemented)");
		expect(html).toContain("Threats &amp; Mitigations (2)");
	});
});

describe("download/report.md (Markdown)", () => {
	test("200, correct content-type/filename, exact section order", async () => {
		const res = await authed(
			`/api/products/${productId}/download/report.md`,
			adminToken,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/markdown");
		expect(res.headers.get("content-disposition")).toBe(
			`attachment; filename="${EXPECTED_SLUG}-report.md"`,
		);
		const md = await res.text();
		expect(
			md.startsWith("# Threat Model Report — Bun Test: Acme/Payments!"),
		).toBe(true);
		const summaryIdx = md.indexOf("## Summary");
		const threatsIdx = md.indexOf("## Threats");
		const mitigationsIdx = md.indexOf("## Mitigations");
		expect(summaryIdx).toBeGreaterThan(0);
		expect(threatsIdx).toBeGreaterThan(summaryIdx);
		expect(mitigationsIdx).toBeGreaterThan(threatsIdx);
		expect(md).toContain("| Total threats | 2 |");
		expect(md).toContain("| Mitigated threats | 1 (50%) |");
		expect(md).toContain(
			"| n1 | Session Hijacking | Spoofing | critical | identified | 25 |",
		);
		expect(md.endsWith("_Exported from ThreatAtlas_")).toBe(true);
	});
});

describe("download/report.docx", () => {
	test("200, correct content-type/filename, valid OOXML zip with expected structure", async () => {
		const res = await authed(
			`/api/products/${productId}/download/report.docx`,
			adminToken,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe(
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		);
		expect(res.headers.get("content-disposition")).toBe(
			`attachment; filename="${EXPECTED_SLUG}-report.docx"`,
		);
		const bytes = new Uint8Array(await res.arrayBuffer());
		// ZIP local file header magic number.
		expect(bytes[0]).toBe(0x50);
		expect(bytes[1]).toBe(0x4b);

		const { unzipSync, strFromU8 } = await import("fflate");
		const files = unzipSync(bytes);
		expect(Object.keys(files)).toContain("word/document.xml");
		expect(Object.keys(files)).toContain("[Content_Types].xml");
		const xml = strFromU8(files["word/document.xml"]!);
		expect(xml).toContain("Threat Model Report");
		expect(xml).toContain("Session Hijacking");
		expect(xml).toContain("Project Metadata");
		expect(xml).toContain("Diagrams");
		expect(xml).toContain("Summary");
	});
});

describe("download/bundle (ZIP)", () => {
	test("200, correct content-type/filename, contains all 6 expected files", async () => {
		const res = await authed(
			`/api/products/${productId}/download/bundle`,
			adminToken,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/zip");
		expect(res.headers.get("content-disposition")).toBe(
			`attachment; filename="${EXPECTED_SLUG}-threatatlas.zip"`,
		);
		const bytes = new Uint8Array(await res.arrayBuffer());

		const { unzipSync } = await import("fflate");
		const files = unzipSync(bytes);
		const names = Object.keys(files).sort();
		expect(names).toEqual(
			[
				`${EXPECTED_SLUG}/diagrams.json`,
				`${EXPECTED_SLUG}/threats-mitigations.csv`,
				`${EXPECTED_SLUG}/report.html`,
				`${EXPECTED_SLUG}/report.md`,
				`${EXPECTED_SLUG}/report.docx`,
				`${EXPECTED_SLUG}/README.txt`,
			].sort(),
		);
	});
});

describe("security-status", () => {
	test("default thresholds -> pass=true, correct aggregate counts", async () => {
		const res = await authed(
			`/api/products/${productId}/security-status`,
			adminToken,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			pass: boolean;
			failures: string[];
			summary: {
				total_threats: number;
				by_severity: Record<string, number>;
				mitigation_ratio: number;
				active_mitigations: number;
				mitigated_threats: number;
			};
		};
		expect(body.pass).toBe(true);
		expect(body.failures).toEqual([]);
		expect(body.summary.total_threats).toBe(2);
		expect(body.summary.by_severity).toEqual({
			critical: 1,
			high: 0,
			medium: 1,
			low: 0,
			unscored: 0,
		});
		expect(body.summary.mitigated_threats).toBe(1);
		expect(body.summary.active_mitigations).toBe(1);
		expect(body.summary.mitigation_ratio).toBe(0.5);
	});

	test("fail_on_critical=true -> pass=false with expected failure message", async () => {
		const res = await authed(
			`/api/products/${productId}/security-status?fail_on_critical=true`,
			adminToken,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { pass: boolean; failures: string[] };
		expect(body.pass).toBe(false);
		expect(body.failures).toEqual([
			"1 critical threat(s) require immediate attention",
		]);
	});

	test("min_mitigation_ratio + fail_on_unmitigated_high -> both failures reported", async () => {
		const res = await authed(
			`/api/products/${productId}/security-status?min_mitigation_ratio=0.9&fail_on_unmitigated_high=true`,
			adminToken,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { pass: boolean; failures: string[] };
		expect(body.pass).toBe(false);
		expect(body.failures).toEqual([
			"1 high/critical threat(s) have no active mitigation",
			"Mitigation ratio 50% is below required threshold 90%",
		]);
	});

	test("invalid boolean query param -> 422 bool_parsing", async () => {
		const res = await authed(
			`/api/products/${productId}/security-status?fail_on_critical=notabool`,
			adminToken,
		);
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			detail: { type: string; loc: string[]; msg: string; input: string }[];
		};
		expect(body.detail[0]).toEqual({
			type: "bool_parsing",
			loc: ["query", "fail_on_critical"],
			msg: "Input should be a valid boolean, unable to interpret input",
			input: "notabool",
		});
	});

	test("invalid float query param -> 422 float_parsing", async () => {
		const res = await authed(
			`/api/products/${productId}/security-status?min_mitigation_ratio=abc`,
			adminToken,
		);
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			detail: { type: string; loc: string[]; msg: string; input: string }[];
		};
		expect(body.detail[0]).toEqual({
			type: "float_parsing",
			loc: ["query", "min_mitigation_ratio"],
			msg: "Input should be a valid number, unable to parse string as a number",
			input: "abc",
		});
	});

	test("403 for a user with no access to the product", async () => {
		const res = await authed(
			`/api/products/${productId}/security-status`,
			standardToken,
		);
		expect(res.status).toBe(403);
	});
});
