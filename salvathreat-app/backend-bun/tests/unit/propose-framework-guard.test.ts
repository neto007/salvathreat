/**
 * Server-side guard against saving a threat/mitigation into a model whose
 * framework doesn't match the KB entry's own framework — the system prompt
 * calls this "the most important rule" but, before this test's fix, nothing
 * actually enforced it: a live analysis saved an OWASP Mobile Top 10 threat
 * (via a Component Library curated id) into a STRIDE model. Pure DB logic,
 * no LLM needed — exercises `proposeThreat`/`proposeMitigation` and their
 * batch counterparts directly.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	proposeMitigation,
	proposeMitigationsBatch,
	proposeThreat,
	proposeThreatsBatch,
	type ToolDeps,
} from "../../src/ai/tools";
import { prisma } from "../../src/database";

let productId: number;
let diagramId: number;
// Two real, distinct-framework KB entries, looked up rather than hardcoded
// so this survives catalog reseeding.
let strideThreatId: number;
let otherFrameworkThreatId: number;
let otherFrameworkThreatName: string;
let strideMitigationId: number;
let otherFrameworkMitigationId: number;

const STRIDE = 1;

function deps(overrides: Partial<ToolDeps> = {}): ToolDeps {
	return {
		diagramId,
		conversationId: 0,
		modelId: 999_999, // no diagram_threats/diagram_mitigations row exists for this — every call here is a fresh proposal, never an "already exists" skip
		frameworkId: STRIDE,
		proposals: [],
		pendingModelProposalId: null,
		emit: () => {},
		...overrides,
	};
}

beforeAll(async () => {
	const product = await prisma.products.create({
		data: {
			name: "bun-test-framework-guard-product",
			users: { connect: { id: 1 } },
		},
	});
	productId = product.id;
	const diagram = await prisma.diagrams.create({
		data: {
			name: "bun-test-framework-guard-diagram",
			products: { connect: { id: productId } },
			users: { connect: { id: 1 } },
			diagram_data: {
				nodes: [{ id: "el", data: { label: "Element", type: "process" } }],
				edges: [],
			},
		},
	});
	diagramId = diagram.id;

	const stride = await prisma.threats.findFirstOrThrow({
		where: { framework_id: STRIDE, is_custom: false },
	});
	strideThreatId = stride.id;
	const other = await prisma.threats.findFirstOrThrow({
		where: { framework_id: { not: STRIDE }, is_custom: false },
	});
	otherFrameworkThreatId = other.id;
	otherFrameworkThreatName = other.name;

	const strideMit = await prisma.mitigations.findFirstOrThrow({
		where: { framework_id: STRIDE, is_custom: false },
	});
	strideMitigationId = strideMit.id;
	const otherMit = await prisma.mitigations.findFirstOrThrow({
		where: { framework_id: { not: STRIDE }, is_custom: false },
	});
	otherFrameworkMitigationId = otherMit.id;
});

afterAll(async () => {
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
});

describe("proposeThreat / proposeThreatsBatch — framework guard", () => {
	test("proposeThreat accepts a KB id from the active framework", async () => {
		const d = deps();
		const result = await proposeThreat(d, {
			element_id: "el",
			element_type: "process",
			threat_id: strideThreatId,
			reasoning: "test",
		});
		expect(result).toContain("registered");
		expect(d.proposals).toHaveLength(1);
	});

	test("proposeThreat rejects a KB id from a different framework, with no proposal recorded", async () => {
		const d = deps();
		const result = await proposeThreat(d, {
			element_id: "el",
			element_type: "process",
			threat_id: otherFrameworkThreatId,
			reasoning: "test",
		});
		expect(result).toContain("Skipped");
		expect(result).toContain(otherFrameworkThreatName);
		expect(d.proposals).toHaveLength(0);
	});

	test("proposeThreat with frameworkId unset (pre-STEP -1) accepts any framework's id — no regression", async () => {
		const d = deps({ frameworkId: null });
		const result = await proposeThreat(d, {
			element_id: "el",
			element_type: "process",
			threat_id: otherFrameworkThreatId,
			reasoning: "test",
		});
		expect(result).toContain("registered");
		expect(d.proposals).toHaveLength(1);
	});

	test("proposeThreatsBatch silently drops the mismatched item and registers the matching one, reporting both counts", async () => {
		const d = deps();
		const result = await proposeThreatsBatch(d, {
			items: [
				{
					element_id: "el",
					element_type: "process",
					threat_id: strideThreatId,
					reasoning: "ok",
				},
				{
					element_id: "el",
					element_type: "process",
					threat_id: otherFrameworkThreatId,
					reasoning: "wrong framework",
				},
			],
		});
		expect(d.proposals).toHaveLength(1);
		expect(d.proposals[0]?.threat_id).toBe(strideThreatId);
		expect(result).toContain("Registered 1 threats");
		expect(result).toContain("1 belonging to a different framework");
	});
});

describe("proposeMitigation / proposeMitigationsBatch — framework guard", () => {
	test("proposeMitigation accepts a KB id from the active framework", async () => {
		const d = deps();
		const result = await proposeMitigation(d, {
			element_id: "el",
			element_type: "process",
			mitigation_id: strideMitigationId,
			reasoning: "test",
		});
		expect(result).toContain("registered");
		expect(d.proposals).toHaveLength(1);
	});

	test("proposeMitigation rejects a KB id from a different framework", async () => {
		const d = deps();
		const result = await proposeMitigation(d, {
			element_id: "el",
			element_type: "process",
			mitigation_id: otherFrameworkMitigationId,
			reasoning: "test",
		});
		expect(result).toContain("Skipped");
		expect(d.proposals).toHaveLength(0);
	});

	test("proposeMitigationsBatch drops only the mismatched item", async () => {
		const d = deps();
		const result = await proposeMitigationsBatch(d, {
			items: [
				{
					element_id: "el",
					element_type: "process",
					mitigation_id: strideMitigationId,
					reasoning: "ok",
				},
				{
					element_id: "el",
					element_type: "process",
					mitigation_id: otherFrameworkMitigationId,
					reasoning: "wrong framework",
				},
			],
		});
		expect(d.proposals).toHaveLength(1);
		expect(d.proposals[0]?.mitigation_id).toBe(strideMitigationId);
		expect(result).toContain("Registered 1 mitigations");
		expect(result).toContain("1 belonging to a different framework");
	});
});
