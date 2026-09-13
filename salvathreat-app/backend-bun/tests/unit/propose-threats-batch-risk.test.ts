/**
 * Regression tests for the risk-assessment fields on `propose_threats_batch`
 * (and the shared approval-write path) — likelihood/impact used to be
 * hard-coded to `null` on every batch item regardless of what the model
 * passed (the field didn't even exist on the schema), and the tool
 * description told the model NOT to set them during regular analysis.
 * Fixed so a threat proposal always carries a risk assessment (likelihood,
 * impact, and an optional `risk_comment` saved into `diagram_threats
 * .comments` on approval) unless the model genuinely has no signal to score
 * from. Pure DB logic, no LLM needed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	type Proposal,
	proposeThreatsBatch,
	type ToolDeps,
} from "../../src/ai/tools";
import { prisma } from "../../src/database";
import { approveProposal } from "../../src/services/ai-service";

const STRIDE = 1;

let productId: number;
let diagramId: number;
let modelId: number;
let strideThreatId: number;

function deps(overrides: Partial<ToolDeps> = {}): ToolDeps {
	return {
		diagramId,
		conversationId: 0,
		modelId,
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
			name: "bun-test-threats-batch-risk-product",
			users: { connect: { id: 1 } },
		},
	});
	productId = product.id;
	const diagram = await prisma.diagrams.create({
		data: {
			name: "bun-test-threats-batch-risk-diagram",
			products: { connect: { id: productId } },
			users: { connect: { id: 1 } },
			diagram_data: {
				nodes: [{ id: "el", data: { label: "Element", type: "process" } }],
				edges: [],
			},
		},
	});
	diagramId = diagram.id;
	const model = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: STRIDE,
			name: "STRIDE model",
			created_by: 1,
		},
	});
	modelId = model.id;
	const stride = await prisma.threats.findFirstOrThrow({
		where: { framework_id: STRIDE, is_custom: false },
	});
	strideThreatId = stride.id;
});

afterAll(async () => {
	await prisma.diagram_threats
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.ai_messages
		.deleteMany({ where: { ai_conversations: { diagram_id: diagramId } } })
		.catch(() => {});
	await prisma.ai_conversations
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.models.deleteMany({ where: { id: modelId } }).catch(() => {});
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
});

describe("proposeThreatsBatch — risk assessment fields", () => {
	test("with likelihood/impact -> computes risk_score/severity and carries risk_comment", async () => {
		const d = deps();
		await proposeThreatsBatch(d, {
			items: [
				{
					element_id: "el",
					element_type: "process",
					threat_id: strideThreatId,
					reasoning: "internet-facing with no authentication",
					likelihood: 5,
					impact: 4,
					risk_comment: "Borderline between major and catastrophic impact.",
				},
			],
		});
		expect(d.proposals).toHaveLength(1);
		const p = d.proposals[0] as Proposal;
		expect(p.likelihood).toBe(5);
		expect(p.impact).toBe(4);
		expect(p.risk_score).toBe(20);
		expect(p.severity).toBe("critical");
		expect(p.risk_comment).toBe(
			"Borderline between major and catastrophic impact.",
		);
	});

	test("without likelihood/impact -> risk fields stay null (still allowed when genuinely unjudgeable)", async () => {
		const d = deps();
		await proposeThreatsBatch(d, {
			items: [
				{
					element_id: "el",
					element_type: "process",
					threat_id: strideThreatId,
					reasoning: "generic finding",
				},
			],
		});
		expect(d.proposals).toHaveLength(1);
		const p = d.proposals[0] as Proposal;
		expect(p.likelihood).toBeNull();
		expect(p.impact).toBeNull();
		expect(p.risk_score).toBeNull();
		expect(p.severity).toBeNull();
		expect(p.risk_comment).toBeNull();
	});

	test("approving a threat proposal with a risk_comment saves it into diagram_threats.comments", async () => {
		const proposal: Proposal = {
			id: "prop_t_risk_test0001",
			type: "threat",
			element_id: "el",
			element_type: "process",
			threat_id: strideThreatId,
			name: "Test threat",
			description: "",
			category: null,
			model_id: modelId,
			reasoning: "test",
			confidence: "high",
			likelihood: 3,
			impact: 3,
			risk_score: 9,
			severity: "medium",
			risk_comment: "Moderate on both axes given partial mitigations upstream.",
			status: "pending",
		};
		const conv = await prisma.ai_conversations.create({
			data: { diagram_id: diagramId, user_id: 1, title: "risk-comment-test" },
		});
		const msg = await prisma.ai_messages.create({
			data: {
				conversation_id: conv.id,
				role: "assistant",
				content: "test",
				proposals: [proposal] as unknown as object,
			},
		});
		const result = await approveProposal(
			{ id: msg.id, proposals: [proposal] },
			proposal.id,
			diagramId,
			1,
		);
		const dt = await prisma.diagram_threats.findUniqueOrThrow({
			where: { id: result.id as number },
		});
		expect(dt.comments).toBe(
			"Moderate on both axes given partial mitigations upstream.",
		);
		expect(dt.likelihood).toBe(3);
		expect(dt.impact).toBe(3);
	});
});
