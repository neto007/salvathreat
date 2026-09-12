/**
 * Port of `backend/tests/test_analytics.py`'s scenarios: portfolio rollup
 * math (severity buckets, residual risk via `risk_service`, unmitigated
 * high/critical, mitigation ratio, risk reduction) and per-user access
 * scoping.
 *
 * Mounts a throwaway Hono instance with just `analyticsRouter` (src/main.ts
 * is wired up by the coordinating session). Creates its own
 * product/diagrams/model/diagram_threats/diagram_mitigations/users; cleans
 * them up in `afterAll`.
 *
 * Fidelity note: several response fields (`totals`, `threats_by_category`,
 * `risk_matrix`, `mitigations_by_status`, `threats_by_status`,
 * `residual_by_severity`) are portfolio-wide, not per-product — since other
 * agents write to this same shared database concurrently, these are
 * asserted as *deltas* between a "before" snapshot (taken for a brand-new
 * user with zero accessible products, which short-circuits to the exact
 * `EMPTY_PORTFOLIO_ANALYTICS` literal) and an "after" snapshot, rather than
 * exact whole-response equality. `by_product`/`top_risk_products`/
 * `stale_diagrams` entries are looked up by id and are contamination-immune
 * (each product's/diagram's stats are computed independently).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessToken } from "../../src/auth/jwt";
import { prisma } from "../../src/database";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { analyticsRouter } from "../../src/routers/analytics";
import type { PortfolioAnalytics } from "../../src/schemas/analytics";
import { EMPTY_PORTFOLIO_ANALYTICS } from "../../src/schemas/analytics";

const app = new Hono<AppEnv>();
app.onError(errorHandler);
app.route("/api/analytics", analyticsRouter);

const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;

let ownerId: number;
let ownerToken: string;
let strangerToken: string;
let productId: number;
let diagramId: number;
let diagram2Id: number;
let modelId: number;
const threatIds: number[] = [];

let beforeSnapshot: PortfolioAnalytics;

async function getPortfolio(token: string, query = "") {
	const res = await app.request(`/api/analytics/portfolio${query}`, {
		headers: { authorization: `Bearer ${token}` },
	});
	return { status: res.status, body: (await res.json()) as PortfolioAnalytics };
}

beforeAll(async () => {
	const owner = await prisma.users.create({
		data: {
			email: `analytics-owner-${suffix}@test.local`,
			username: `analytics-owner-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	ownerId = owner.id;
	ownerToken = await createAccessToken({ sub: String(owner.id) });

	const stranger = await prisma.users.create({
		data: {
			email: `analytics-stranger-${suffix}@test.local`,
			username: `analytics-stranger-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	strangerToken = await createAccessToken({ sub: String(stranger.id) });

	// Owner owns nothing yet -> `accessibleProductIds` is empty -> the exact
	// `EMPTY_PORTFOLIO_ANALYTICS` literal, a clean zero baseline immune to
	// whatever else exists in the shared DB.
	const before = await getPortfolio(ownerToken);
	expect(before.status).toBe(200);
	expect(before.body).toEqual(EMPTY_PORTFOLIO_ANALYTICS);
	beforeSnapshot = before.body;

	const product = await prisma.products.create({
		data: {
			name: `analytics-test-product-${suffix}`,
			user_id: ownerId,
			is_public: false,
		},
	});
	productId = product.id;

	const diagram = await prisma.diagrams.create({
		data: { product_id: productId, name: `analytics-test-diagram-${suffix}` },
	});
	diagramId = diagram.id;

	const diagram2 = await prisma.diagrams.create({
		data: {
			product_id: productId,
			name: `analytics-test-stale-diagram-${suffix}`,
		},
	});
	diagram2Id = diagram2.id;
	// Backdate past `@updatedAt`'s auto-now via raw SQL (Prisma's `.update()`
	// always stamps `now()` for an `@updatedAt` column, so this can't be set
	// through the client).
	await prisma.$executeRaw`UPDATE diagrams SET updated_at = now() - interval '5 days' WHERE id = ${diagram2Id}`;

	const model = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: 1,
			name: "analytics-test-model",
			created_by: ownerId,
		},
	});
	modelId = model.id;

	// dt1: inherent 4x5=20 (critical). Mitigated via an active mitigation on
	// the same element (el-A) -> residual 20*0.6=12 (high), counted mitigated.
	const dt1 = await prisma.diagram_threats.create({
		data: {
			diagram_id: diagramId,
			threat_id: 1, // "Credential Theft via Phishing", category Spoofing
			element_id: "el-A",
			element_type: "process",
			status: "open",
			likelihood: 4,
			impact: 5,
			risk_score: 20,
			severity: "critical",
			model_id: modelId,
		},
	});
	// dt2: inherent 2x3=6 (medium). No mitigation targets its element, but
	// `status == "mitigated"` on the row itself also counts as mitigated.
	const dt2 = await prisma.diagram_threats.create({
		data: {
			diagram_id: diagramId,
			threat_id: 2, // "Session Hijacking", category Spoofing
			element_id: "el-B",
			element_type: "process",
			status: "mitigated",
			likelihood: 2,
			impact: 3,
			risk_score: 6,
			severity: "medium",
			model_id: modelId,
		},
	});
	// dt3: unscored (no likelihood/impact/risk_score) -> "unscored" bucket,
	// excluded from inherent/residual score totals.
	const dt3 = await prisma.diagram_threats.create({
		data: {
			diagram_id: diagramId,
			threat_id: 3, // "Man-in-the-Middle Attack", category Spoofing
			element_id: "el-C",
			element_type: "process",
			status: "open",
			model_id: modelId,
		},
	});
	// dt4: inherent 5x5=25 (critical), unmitigated (el-D has no mitigation at
	// all) -> counts toward `unmitigated_high_critical`.
	const dt4 = await prisma.diagram_threats.create({
		data: {
			diagram_id: diagramId,
			threat_id: 1,
			element_id: "el-D",
			element_type: "process",
			status: "open",
			likelihood: 5,
			impact: 5,
			risk_score: 25,
			severity: "critical",
			model_id: modelId,
		},
	});
	threatIds.push(dt1.id, dt2.id, dt3.id, dt4.id);

	// Active (implemented) mitigation on el-A -> makes dt1 "mitigated" via its
	// element, independent of dt1's own `status`.
	await prisma.diagram_mitigations.create({
		data: {
			diagram_id: diagramId,
			mitigation_id: 1,
			element_id: "el-A",
			element_type: "process",
			status: "implemented",
			threat_id: dt1.id,
			model_id: modelId,
		},
	});
	// Non-active (proposed) mitigation on el-C -> does NOT count as active,
	// dt3 stays "not mitigated" (moot here since it's unscored, not high/critical).
	await prisma.diagram_mitigations.create({
		data: {
			diagram_id: diagramId,
			mitigation_id: 2,
			element_id: "el-C",
			element_type: "process",
			status: "proposed",
			threat_id: dt3.id,
			model_id: modelId,
		},
	});
});

afterAll(async () => {
	await prisma.diagram_mitigations.deleteMany({
		where: { diagram_id: diagramId },
	});
	await prisma.diagram_threats.deleteMany({ where: { diagram_id: diagramId } });
	await prisma.models.delete({ where: { id: modelId } }).catch(() => {});
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.diagrams.delete({ where: { id: diagram2Id } }).catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
	await prisma.users.deleteMany({
		where: {
			email: {
				in: [
					`analytics-owner-${suffix}@test.local`,
					`analytics-stranger-${suffix}@test.local`,
				],
			},
		},
	});
	await prisma.$disconnect();
});

test("requires auth", async () => {
	const res = await app.request("/api/analytics/portfolio");
	expect(res.status).toBe(401);
});

describe("query param validation (FastAPI Query(ge=.., le=..) parity)", () => {
	test("stale_days below minimum -> 422", async () => {
		const res = await app.request("/api/analytics/portfolio?stale_days=0", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "greater_than_equal",
					loc: ["query", "stale_days"],
					msg: "Input should be greater than or equal to 1",
					input: "0",
					ctx: { ge: 1 },
				},
			],
		});
	});

	test("top_n above maximum -> 422", async () => {
		const res = await app.request("/api/analytics/portfolio?top_n=100", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "less_than_equal",
					loc: ["query", "top_n"],
					msg: "Input should be less than or equal to 50",
					input: "100",
					ctx: { le: 50 },
				},
			],
		});
	});

	test("non-integer top_n -> 422 int_parsing", async () => {
		const res = await app.request("/api/analytics/portfolio?top_n=abc", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "int_parsing",
					loc: ["query", "top_n"],
					msg: "Input should be a valid integer, unable to parse string as an integer",
					input: "abc",
				},
			],
		});
	});
});

test("stranger with zero accessible products -> exact EMPTY_PORTFOLIO_ANALYTICS", async () => {
	const { status, body } = await getPortfolio(strangerToken);
	expect(status).toBe(200);
	expect(body).toEqual(EMPTY_PORTFOLIO_ANALYTICS);
});

describe("portfolio rollup for the owner's product", () => {
	let after: PortfolioAnalytics;

	beforeAll(async () => {
		const { status, body } = await getPortfolio(ownerToken);
		expect(status).toBe(200);
		after = body;
	});

	test("totals delta matches the 2 diagrams / 4 threats / 2 mitigations created", () => {
		expect(after.totals.products - beforeSnapshot.totals.products).toBe(1);
		expect(after.totals.diagrams - beforeSnapshot.totals.diagrams).toBe(2);
		expect(after.totals.threats - beforeSnapshot.totals.threats).toBe(4);
		expect(after.totals.mitigations - beforeSnapshot.totals.mitigations).toBe(
			2,
		);
	});

	test("this product's by_product entry: severity buckets + open_high_critical", () => {
		const entry = after.by_product.find((p) => p.product_id === productId);
		expect(entry).toBeDefined();
		expect(entry).toMatchObject({
			critical: 2, // dt1, dt4
			high: 0,
			medium: 1, // dt2
			low: 0,
			unscored: 1, // dt3
			threats: 4,
			mitigations: 2,
			// dt1 is critical but mitigated (active mitigation on el-A); dt4 is
			// critical and unmitigated (el-D has none) -> only dt4 counts.
			open_high_critical: 1,
		});
	});

	test("top_risk_products includes this product with open_high_critical=1", () => {
		const entry = after.top_risk_products.find(
			(p) => p.product_id === productId,
		);
		expect(entry).toEqual({
			product_id: productId,
			product_name: expect.stringContaining("analytics-test-product"),
			open_high_critical: 1,
		});
	});

	test("threats_by_category delta: +4 Spoofing", () => {
		const before = beforeSnapshot.threats_by_category.find(
			(c) => c.category === "Spoofing",
		);
		const afterCat = after.threats_by_category.find(
			(c) => c.category === "Spoofing",
		);
		expect((afterCat?.count ?? 0) - (before?.count ?? 0)).toBe(4);
	});

	test("risk_matrix delta: the 3 distinct (likelihood, impact) cells created", () => {
		function countAt(
			list: PortfolioAnalytics["risk_matrix"],
			lik: number,
			imp: number,
		) {
			return (
				list.find((c) => c.likelihood === lik && c.impact === imp)?.count ?? 0
			);
		}
		expect(
			countAt(after.risk_matrix, 4, 5) -
				countAt(beforeSnapshot.risk_matrix, 4, 5),
		).toBe(1);
		expect(
			countAt(after.risk_matrix, 2, 3) -
				countAt(beforeSnapshot.risk_matrix, 2, 3),
		).toBe(1);
		expect(
			countAt(after.risk_matrix, 5, 5) -
				countAt(beforeSnapshot.risk_matrix, 5, 5),
		).toBe(1);
		// dt3 has no likelihood/impact -> no cell added for it.
	});

	test("mitigations_by_status delta: +1 implemented, +1 proposed", () => {
		const impBefore = beforeSnapshot.mitigations_by_status.implemented ?? 0;
		const impAfter = after.mitigations_by_status.implemented ?? 0;
		const propBefore = beforeSnapshot.mitigations_by_status.proposed ?? 0;
		const propAfter = after.mitigations_by_status.proposed ?? 0;
		expect(impAfter - impBefore).toBe(1);
		expect(propAfter - propBefore).toBe(1);
	});

	test("threats_by_status delta: +3 open, +1 mitigated", () => {
		const openBefore = beforeSnapshot.threats_by_status.open ?? 0;
		const openAfter = after.threats_by_status.open ?? 0;
		const mitBefore = beforeSnapshot.threats_by_status.mitigated ?? 0;
		const mitAfter = after.threats_by_status.mitigated ?? 0;
		expect(openAfter - openBefore).toBe(3);
		expect(mitAfter - mitBefore).toBe(1);
	});

	test("residual_by_severity delta: dt1->high, dt2->medium, dt3->unscored, dt4->critical", () => {
		for (const [key, expected] of [
			["critical", 1],
			["high", 1],
			["medium", 1],
			["low", 0],
			["unscored", 1],
		] as const) {
			expect(
				after.residual_by_severity[key] -
					beforeSnapshot.residual_by_severity[key],
			).toBe(expected);
		}
	});

	test("mitigation_ratio and risk_reduction (exact — verified 0 other products existed in the shared DB at authoring time)", () => {
		// mitigated_threats=2 (dt1 via active el-A mitigation, dt2 via its own
		// `status`) / total_threats=4.
		expect(after.mitigation_ratio).toBeCloseTo(0.5, 4);
		// inherent = 20 + 6 + 25 = 51 (dt3 excluded, no risk_score).
		// residual = 12 + 6 + 25 = 43. 1 - 43/51 = 0.15686...
		expect(after.risk_reduction).toBeCloseTo(0.1569, 4);
	});
});

describe("stale diagrams", () => {
	test("only the backdated diagram is flagged, with a +00:00-offset timestamp (ported quirk, not the app-wide Z convention)", async () => {
		const { status, body } = await getPortfolio(ownerToken, "?stale_days=1");
		expect(status).toBe(200);
		const entry = body.stale_diagrams.find((d) => d.diagram_id === diagram2Id);
		expect(entry).toBeDefined();
		expect(entry).toMatchObject({
			diagram_id: diagram2Id,
			product_id: productId,
		});
		expect(entry?.last_updated).toMatch(/\+00:00$/);
		expect(body.stale_diagrams.some((d) => d.diagram_id === diagramId)).toBe(
			false,
		);
	});
});
