/**
 * Port of `backend/app/routers/analytics.py`.
 *
 * Portfolio-level analytics across all products a user can access. The
 * frontend Analytics page historically fetched every product, diagram and
 * threat and aggregated them in the browser. This endpoint does the rollup
 * server-side in a handful of queries, scoped to what the caller may see, so
 * the client gets an org-wide risk picture without downloading the whole
 * dataset.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import type { AppEnv } from "../hono-env";
import {
	ACTIVE_MITIGATION_STATUSES,
	EMPTY_PORTFOLIO_ANALYTICS,
	type PortfolioAnalytics,
	type ProductRiskEntry,
	type SeverityCounts,
} from "../schemas/analytics";
import { residualRisk } from "../services/risk";
import { parseIntQueryParam } from "../utils/fastapi-params";

export const analyticsRouter = new Hono<AppEnv>();
analyticsRouter.use("*", requireAuth);

/**
 * IDs of products the user owns, collaborates on, or that are public.
 *
 * NOTE (finding, not a Bun-porting artifact — see docs/bun-migration-findings.md):
 * `analytics.py`'s docstring for this helper claims it "mirrors the access
 * rule used by the search router so the two stay consistent", but it does
 * not: this checks `user.effective_role`, while `search.py`'s inline
 * equivalent checks `user.role` (the same role-vs-effective_role split
 * already documented for `products.py` in finding #2). Ported as each
 * source file actually behaves, not as its comment claims.
 */
async function accessibleProductIds(user: {
	id: number;
	effectiveRole: string;
}): Promise<number[]> {
	if (user.effectiveRole === "admin") {
		const rows = await prisma.products.findMany({ select: { id: true } });
		return rows.map((r) => r.id);
	}
	const rows = await prisma.products.findMany({
		where: {
			OR: [
				{ user_id: user.id },
				{ product_collaborators: { some: { user_id: user.id } } },
				{ is_public: true },
			],
		},
		select: { id: true },
		distinct: ["id"],
	});
	return rows.map((r) => r.id);
}

function emptySeverityCounts(): SeverityCounts {
	return { critical: 0, high: 0, medium: 0, low: 0, unscored: 0 };
}

function round4(x: number): number {
	return Math.round(x * 10000) / 10000;
}

/**
 * `analytics.py` builds `last_updated` with raw `datetime.isoformat()`
 * (`+00:00` suffix), not through the app-wide Pydantic/jsonable_encoder path
 * that renders every other timestamp in the API as `...Z` (see
 * `schemas/product.ts::serializeProduct`, `errors.ts` timestamp notes).
 * Confirmed live: `GET /api/analytics/portfolio` returned
 * `"last_updated": "2026-02-23T01:19:43.181414+00:00"` for a backdated
 * diagram. This is a genuine inconsistency in the Python source, not a
 * porting artifact — replicated here rather than "fixed" to the `Z`
 * convention. See docs/bun-migration-findings.md.
 */
function isoOffset(d: Date): string {
	return d.toISOString().replace("Z", "+00:00");
}

analyticsRouter.get("/portfolio", async (c) => {
	const user = getCurrentUser(c);
	const staleDays = parseIntQueryParam(
		"stale_days",
		c.req.query("stale_days"),
		{
			default: 90,
			ge: 1,
			le: 3650,
		},
	);
	const topN = parseIntQueryParam("top_n", c.req.query("top_n"), {
		default: 5,
		ge: 1,
		le: 50,
	});

	const productIds = await accessibleProductIds(user);
	if (productIds.length === 0) {
		return c.json(EMPTY_PORTFOLIO_ANALYTICS);
	}

	const products = await prisma.products.findMany({
		where: { id: { in: productIds } },
		include: {
			diagrams: {
				include: {
					diagram_threats: { include: { threats: true } },
					diagram_mitigations: true,
				},
			},
		},
	});

	const bySeverity = emptySeverityCounts();
	const residualBySeverity = emptySeverityCounts();
	const byStatus: Record<string, number> = {};
	const mitigationsByStatus: Record<string, number> = {};
	const byCategory: Record<string, number> = {};
	// Risk matrix keyed by "likelihood:impact" -> count.
	const riskMatrix = new Map<string, number>();
	let totalThreats = 0;
	let totalMitigations = 0;
	let totalDiagrams = 0;
	let mitigatedThreats = 0;
	let unmitigatedHighCritical = 0;
	let inherentScoreTotal = 0;
	let residualScoreTotal = 0;

	const cutoff = new Date(Date.now() - staleDays * 24 * 60 * 60 * 1000);
	const staleDiagrams: {
		diagram_id: number;
		diagram_name: string;
		product_id: number;
		product_name: string;
		last_updated: string;
	}[] = [];
	const productRisk: ProductRiskEntry[] = [];

	for (const product of products) {
		let pHighCriticalOpen = 0;
		const pSev = emptySeverityCounts();
		let pMitigations = 0;

		for (const diagram of product.diagrams) {
			totalDiagrams += 1;

			const activeMitigatedElements = new Set(
				diagram.diagram_mitigations
					.filter((dm) => ACTIVE_MITIGATION_STATUSES.has(dm.status))
					.map((dm) => dm.element_id),
			);
			totalMitigations += diagram.diagram_mitigations.length;
			pMitigations += diagram.diagram_mitigations.length;
			for (const dm of diagram.diagram_mitigations) {
				mitigationsByStatus[dm.status] =
					(mitigationsByStatus[dm.status] ?? 0) + 1;
			}

			// Map element -> active mitigation statuses, for residual risk.
			const elementMitigationStatuses = new Map<string, string[]>();
			for (const dm of diagram.diagram_mitigations) {
				if (ACTIVE_MITIGATION_STATUSES.has(dm.status)) {
					const list = elementMitigationStatuses.get(dm.element_id) ?? [];
					list.push(dm.status);
					elementMitigationStatuses.set(dm.element_id, list);
				}
			}

			for (const dt of diagram.diagram_threats) {
				totalThreats += 1;
				const sev = dt.severity ?? "unscored";
				bySeverity[sev as keyof SeverityCounts] =
					(bySeverity[sev as keyof SeverityCounts] ?? 0) + 1;
				pSev[sev as keyof SeverityCounts] =
					(pSev[sev as keyof SeverityCounts] ?? 0) + 1;
				byStatus[dt.status] = (byStatus[dt.status] ?? 0) + 1;

				const category = dt.threats?.category || "Uncategorized";
				byCategory[category] = (byCategory[category] ?? 0) + 1;

				if (dt.likelihood !== null && dt.impact !== null) {
					const cell = `${dt.likelihood}:${dt.impact}`;
					riskMatrix.set(cell, (riskMatrix.get(cell) ?? 0) + 1);
				}

				// Residual risk after active mitigations on the same element.
				const statuses = elementMitigationStatuses.get(dt.element_id) ?? [];
				const [resScore, resSev] = residualRisk(
					dt.likelihood,
					dt.impact,
					statuses,
				);
				const resSevKey = (resSev ?? "unscored") as keyof SeverityCounts;
				residualBySeverity[resSevKey] =
					(residualBySeverity[resSevKey] ?? 0) + 1;
				if (dt.risk_score !== null) {
					inherentScoreTotal += dt.risk_score;
					residualScoreTotal += resScore !== null ? resScore : dt.risk_score;
				}

				const isMitigated =
					dt.status === "mitigated" ||
					activeMitigatedElements.has(dt.element_id);
				if (isMitigated) mitigatedThreats += 1;
				if (
					(dt.severity === "high" || dt.severity === "critical") &&
					!isMitigated
				) {
					unmitigatedHighCritical += 1;
					pHighCriticalOpen += 1;
				}
			}

			const updated = diagram.updated_at;
			if (updated !== null && updated < cutoff) {
				staleDiagrams.push({
					diagram_id: diagram.id,
					diagram_name: diagram.name,
					product_id: product.id,
					product_name: product.name,
					last_updated: isoOffset(updated),
				});
			}
		}

		// `sum(p_sev.values())` in Python sums *all* keys, including any beyond
		// the five pre-seeded ones (a severity value outside the known set
		// would still land in the dict under its own key) — sum dynamically
		// rather than naming the five fields, to match that exactly.
		const productTotal = Object.values(pSev).reduce((a, b) => a + b, 0);
		productRisk.push({
			product_id: product.id,
			product_name: product.name,
			open_high_critical: pHighCriticalOpen,
			critical: pSev.critical,
			high: pSev.high,
			medium: pSev.medium,
			low: pSev.low,
			unscored: pSev.unscored,
			threats: productTotal,
			mitigations: pMitigations,
		});
	}

	const topRiskProducts = productRisk
		.filter((p) => p.open_high_critical > 0)
		.map((p) => ({
			product_id: p.product_id,
			product_name: p.product_name,
			open_high_critical: p.open_high_critical,
		}))
		.sort((a, b) => b.open_high_critical - a.open_high_critical)
		.slice(0, topN);

	// Products that actually have threats, ranked by critical+high for the breakdown.
	const byProduct = productRisk
		.filter((p) => p.threats > 0)
		.sort((a, b) => b.critical + b.high - (a.critical + a.high));

	staleDiagrams.sort((a, b) =>
		a.last_updated < b.last_updated
			? -1
			: a.last_updated > b.last_updated
				? 1
				: 0,
	);

	const topCategories = Object.entries(byCategory)
		.sort((a, b) => b[1] - a[1])
		.map(([category, count]) => ({ category, count }));

	const riskMatrixOut = [...riskMatrix.entries()]
		.map(([key, count]) => {
			const parts = key.split(":");
			const likelihood = Number(parts[0]);
			const impact = Number(parts[1]);
			return { likelihood, impact, count };
		})
		.sort((a, b) => a.likelihood - b.likelihood || a.impact - b.impact);

	const response: PortfolioAnalytics = {
		totals: {
			products: products.length,
			diagrams: totalDiagrams,
			threats: totalThreats,
			mitigations: totalMitigations,
		},
		threats_by_severity: bySeverity,
		residual_by_severity: residualBySeverity,
		threats_by_status: byStatus,
		mitigations_by_status: mitigationsByStatus,
		threats_by_category: topCategories,
		risk_matrix: riskMatrixOut,
		by_product: byProduct,
		mitigation_ratio: totalThreats
			? round4(mitigatedThreats / totalThreats)
			: 1.0,
		risk_reduction: inherentScoreTotal
			? round4(1 - residualScoreTotal / inherentScoreTotal)
			: 0.0,
		unmitigated_high_critical: unmitigatedHighCritical,
		top_risk_products: topRiskProducts,
		stale_diagrams: staleDiagrams.slice(0, topN),
	};
	return c.json(response);
});
