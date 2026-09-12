/**
 * Port of `backend/app/services/risk_service.py`. Pure functions — no DB.
 * Kept as close to the Python line-for-line as JS allows: same constant
 * names (camelCased), same order of branches, same rounding behavior
 * (Python's `round()` on a .5 uses banker's rounding; `Math.round()` in JS
 * rounds half-up — the values here are risk scores from small integer
 * likelihood*impact products times a handful of fixed fractions, so a .5
 * tie is very unlikely in practice, but see docs/bun-migration-findings.md
 * if a real discrepancy ever surfaces).
 */

export type Severity = "critical" | "high" | "medium" | "low";

/** Severity bands, evaluated high-to-low. Matches the historical inline implementation exactly. */
const SEVERITY_BANDS: readonly [number, Severity][] = [
  [20, "critical"],
  [12, "high"],
  [6, "medium"],
  [0, "low"],
];

/** How much an *active* mitigation reduces remaining risk, by mitigation status. */
const MITIGATION_EFFECTIVENESS: Record<string, number> = {
  verified: 0.6,
  implemented: 0.4,
};
const ACTIVE_MITIGATION_STATUSES = new Set(Object.keys(MITIGATION_EFFECTIVENESS));

export function severityForScore(score: number | null): Severity | null {
  if (score === null) return null;
  for (const [minimum, label] of SEVERITY_BANDS) {
    if (score >= minimum) return label;
  }
  return "low";
}

/** Inherent risk: (score, severity) from likelihood x impact. */
export function calculateRisk(
  likelihood: number | null,
  impact: number | null,
): [score: number | null, severity: Severity | null] {
  if (likelihood === null || impact === null) return [null, null];
  const score = likelihood * impact;
  return [score, severityForScore(score)];
}

/**
 * Fraction of inherent risk remaining after the given mitigations. Only
 * mitigations in an *active* status (implemented/verified) count. Effects
 * compound: two implemented mitigations leave 0.6 * 0.6 = 0.36.
 */
export function residualFraction(mitigationStatuses: string[] | null): number {
  let fraction = 1.0;
  for (const status of mitigationStatuses ?? []) {
    const effectiveness = MITIGATION_EFFECTIVENESS[status] ?? 0.0;
    fraction *= 1.0 - effectiveness;
  }
  return Math.round(fraction * 10000) / 10000;
}

/**
 * Residual (score, severity) after applying active mitigations. Residual
 * score is floored at 1 whenever inherent risk exists and any risk remains,
 * so a partially-mitigated threat never silently rounds to zero.
 */
export function residualRisk(
  likelihood: number | null,
  impact: number | null,
  mitigationStatuses: string[] | null,
): [score: number | null, severity: Severity | null] {
  const [inherent] = calculateRisk(likelihood, impact);
  if (inherent === null) return [null, null];
  const fraction = residualFraction(mitigationStatuses);
  const raw = inherent * fraction;
  const score = inherent > 0 && fraction > 0 ? Math.max(Math.round(raw), 1) : Math.round(raw);
  return [score, severityForScore(score)];
}

export interface RiskAssessment {
  likelihood: number | null;
  impact: number | null;
  inherent_score: number | null;
  inherent_severity: Severity | null;
  residual_score: number | null;
  residual_severity: Severity | null;
  active_mitigations: number;
}

/** Full assessment combining inherent and residual risk for a threat. */
export function assess(
  likelihood: number | null,
  impact: number | null,
  mitigationStatuses: string[] | null = null,
): RiskAssessment {
  const [inherentScore, inherentSev] = calculateRisk(likelihood, impact);
  const [residualScore, residualSev] = residualRisk(likelihood, impact, mitigationStatuses);
  const active = (mitigationStatuses ?? []).filter((s) => ACTIVE_MITIGATION_STATUSES.has(s));
  return {
    likelihood,
    impact,
    inherent_score: inherentScore,
    inherent_severity: inherentSev,
    residual_score: residualScore,
    residual_severity: residualSev,
    active_mitigations: active.length,
  };
}
