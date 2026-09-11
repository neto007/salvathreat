/**
 * Port of the response shape built inline in `backend/app/routers/analytics.py`
 * (no Pydantic schema in the Python source — plain dicts — so these
 * interfaces document field order for `routers/analytics.ts`'s serializer).
 */
import type { Severity } from "../services/risk";

export interface SeverityCounts {
	critical: number;
	high: number;
	medium: number;
	low: number;
	unscored: number;
}

export interface ProductRiskEntry {
	product_id: number;
	product_name: string;
	open_high_critical: number;
	critical: number;
	high: number;
	medium: number;
	low: number;
	unscored: number;
	threats: number;
	mitigations: number;
}

export interface TopRiskProduct {
	product_id: number;
	product_name: string;
	open_high_critical: number;
}

export interface CategoryCount {
	category: string;
	count: number;
}

export interface RiskMatrixCell {
	likelihood: number;
	impact: number;
	count: number;
}

export interface StaleDiagram {
	diagram_id: number;
	diagram_name: string;
	product_id: number;
	product_name: string;
	last_updated: string;
}

export interface PortfolioAnalytics {
	totals: {
		products: number;
		diagrams: number;
		threats: number;
		mitigations: number;
	};
	threats_by_severity: SeverityCounts;
	residual_by_severity: SeverityCounts;
	threats_by_status: Record<string, number>;
	mitigations_by_status: Record<string, number>;
	threats_by_category: CategoryCount[];
	risk_matrix: RiskMatrixCell[];
	by_product: Omit<ProductRiskEntry, never>[];
	mitigation_ratio: number;
	risk_reduction: number;
	unmitigated_high_critical: number;
	top_risk_products: TopRiskProduct[];
	stale_diagrams: StaleDiagram[];
}

/** `analytics.py::portfolio_analytics`'s literal `empty` response, verbatim. */
export const EMPTY_PORTFOLIO_ANALYTICS: PortfolioAnalytics = {
	totals: { products: 0, diagrams: 0, threats: 0, mitigations: 0 },
	threats_by_severity: { critical: 0, high: 0, medium: 0, low: 0, unscored: 0 },
	residual_by_severity: {
		critical: 0,
		high: 0,
		medium: 0,
		low: 0,
		unscored: 0,
	},
	threats_by_status: {},
	mitigations_by_status: {},
	threats_by_category: [],
	risk_matrix: [],
	by_product: [],
	mitigation_ratio: 1.0,
	risk_reduction: 0.0,
	unmitigated_high_critical: 0,
	top_risk_products: [],
	stale_diagrams: [],
};

export const ACTIVE_MITIGATION_STATUSES: ReadonlySet<string> = new Set([
	"implemented",
	"verified",
]);

export type { Severity };
