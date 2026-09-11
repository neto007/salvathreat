/** Port of `backend/tests/test_risk_service.py`, case for case. */
import { describe, expect, test } from "bun:test";
import { assess, calculateRisk, residualFraction, residualRisk, severityForScore } from "../../src/services/risk";

describe("calculate_risk bands", () => {
  const cases: [number, number, number, string][] = [
    [5, 5, 25, "critical"],
    [4, 5, 20, "critical"], // boundary: 20 -> critical
    [3, 5, 15, "high"],
    [4, 3, 12, "high"], // boundary: 12 -> high
    [2, 3, 6, "medium"], // boundary: 6 -> medium
    [1, 5, 5, "low"],
    [1, 1, 1, "low"],
  ];
  for (const [likelihood, impact, score, severity] of cases) {
    test(`${likelihood}x${impact} -> ${score} ${severity}`, () => {
      expect(calculateRisk(likelihood, impact)).toEqual([score, severity as never]);
    });
  }
});

test("calculate_risk missing inputs", () => {
  expect(calculateRisk(null, 3)).toEqual([null, null]);
  expect(calculateRisk(3, null)).toEqual([null, null]);
  expect(calculateRisk(null, null)).toEqual([null, null]);
});

test("severity_for_score standalone", () => {
  expect(severityForScore(25)).toBe("critical");
  expect(severityForScore(12)).toBe("high");
  expect(severityForScore(6)).toBe("medium");
  expect(severityForScore(0)).toBe("low");
  expect(severityForScore(null)).toBe(null);
});

describe("residual fraction", () => {
  test("no mitigations", () => {
    expect(residualFraction([])).toBe(1.0);
    expect(residualFraction(null)).toBe(1.0);
  });

  test("inactive statuses have no effect", () => {
    expect(residualFraction(["proposed", "rejected"])).toBe(1.0);
  });

  test("single active", () => {
    expect(residualFraction(["implemented"])).toBeCloseTo(0.6, 4);
    expect(residualFraction(["verified"])).toBeCloseTo(0.4, 4);
  });

  test("compounds", () => {
    expect(residualFraction(["implemented", "verified"])).toBeCloseTo(0.24, 4);
  });
});

describe("residual risk", () => {
  test("reduces score and severity", () => {
    const [score, sev] = residualRisk(5, 5, ["verified"]);
    expect(score).toBe(10);
    expect(sev).toBe("medium");
  });

  test("no mitigation equals inherent", () => {
    expect(residualRisk(4, 5, [])).toEqual([20, "critical"]);
  });

  test("floored at one", () => {
    const [score] = residualRisk(1, 2, ["verified", "verified"]);
    expect(score).toBe(1);
  });

  test("missing inputs", () => {
    expect(residualRisk(null, 3, ["verified"])).toEqual([null, null]);
  });
});

describe("assess() aggregate", () => {
  test("full shape", () => {
    const result = assess(5, 5, ["implemented", "proposed"]);
    expect(result.inherent_score).toBe(25);
    expect(result.inherent_severity).toBe("critical");
    expect(result.residual_score).toBe(15); // 25 * 0.6
    expect(result.residual_severity).toBe("high");
    expect(result.active_mitigations).toBe(1); // only "implemented" is active
  });

  test("unscored threat", () => {
    const result = assess(null, null, []);
    expect(result.inherent_score).toBe(null);
    expect(result.residual_score).toBe(null);
    expect(result.active_mitigations).toBe(0);
  });
});
