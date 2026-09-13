/**
 * Regression test for docs/bun-migration-findings.md #37: `proposeCustomThreat`
 * used to hard-code `severity = "critical"` whenever no likelihood/impact
 * were given, instead of leaving it unset like every other proposal type —
 * a bug ported byte-for-byte from the now-retired Python source. Pure DB
 * logic, no LLM needed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { proposeCustomThreat, type ToolDeps } from "../../src/ai/tools";
import { prisma } from "../../src/database";

let productId: number;
let diagramId: number;

function deps(overrides: Partial<ToolDeps> = {}): ToolDeps {
	return {
		diagramId,
		conversationId: 0,
		modelId: null,
		frameworkId: 1,
		proposals: [],
		pendingModelProposalId: null,
		emit: () => {},
		...overrides,
	};
}

beforeAll(async () => {
	const product = await prisma.products.create({
		data: {
			name: "bun-test-custom-threat-severity-product",
			users: { connect: { id: 1 } },
		},
	});
	productId = product.id;
	const diagram = await prisma.diagrams.create({
		data: {
			name: "bun-test-custom-threat-severity-diagram",
			products: { connect: { id: productId } },
			users: { connect: { id: 1 } },
			diagram_data: {
				nodes: [{ id: "el", data: { label: "Element", type: "process" } }],
				edges: [],
			},
		},
	});
	diagramId = diagram.id;
});

afterAll(async () => {
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
});

describe("proposeCustomThreat — severity fallback", () => {
	test("no likelihood/impact -> severity is null, not 'critical'", async () => {
		const d = deps();
		await proposeCustomThreat(d, {
			element_id: "el",
			element_type: "process",
			name: "Custom threat with no risk scoring",
			description: "test",
			category: "Tampering",
			reasoning: "test",
		});
		expect(d.proposals).toHaveLength(1);
		expect(d.proposals[0]?.severity).toBeNull();
		expect(d.proposals[0]?.risk_score).toBeNull();
	});

	test("with likelihood/impact -> severity is computed normally", async () => {
		const d = deps();
		await proposeCustomThreat(d, {
			element_id: "el",
			element_type: "process",
			name: "Custom threat with risk scoring",
			description: "test",
			category: "Tampering",
			reasoning: "test",
			likelihood: 5,
			impact: 5,
		});
		expect(d.proposals).toHaveLength(1);
		expect(d.proposals[0]?.risk_score).toBe(25);
		expect(d.proposals[0]?.severity).toBe("critical");
	});
});
