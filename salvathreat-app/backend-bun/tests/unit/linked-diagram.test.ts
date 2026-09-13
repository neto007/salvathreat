/**
 * `propose_create_linked_diagram` / `get_linked_diagram_context` — lets the
 * agent give an element on the current diagram its own drill-down diagram
 * in one step (create the new `diagrams` row, build its content, and link
 * it to the parent element), instead of the only previously-possible path:
 * a human manually creating a diagram, building it, and linking it via the
 * Inspector's "linked diagram" dropdown one field at a time. Re-running
 * against an ALREADY-linked element reconciles into that existing diagram
 * (same id-based update-vs-create semantics as propose_diagram_creation)
 * instead of creating a second, orphaned detail diagram for the same
 * element. Pure DB logic, no LLM needed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	getLinkedDiagramContext,
	type Proposal,
	proposeCreateLinkedDiagram,
	type ToolDeps,
} from "../../src/ai/tools";
import { prisma } from "../../src/database";
import { approveProposal } from "../../src/services/ai-service";

let productId: number;
const diagramIds: number[] = [];

/** Same `unknown` detour as diagram-reconciliation.test.ts — see its comment for why. */
function createLinkedDiagram(
	d: ToolDeps,
	args: unknown,
): ReturnType<typeof proposeCreateLinkedDiagram> {
	return proposeCreateLinkedDiagram(
		d,
		args as Parameters<typeof proposeCreateLinkedDiagram>[1],
	);
}

function deps(diagramId: number, overrides: Partial<ToolDeps> = {}): ToolDeps {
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

async function makeDiagram(data: unknown): Promise<number> {
	const diagram = await prisma.diagrams.create({
		data: {
			name: "bun-test-linked-diagram-parent",
			products: { connect: { id: productId } },
			users: { connect: { id: 1 } },
			diagram_data: data as object,
		},
	});
	diagramIds.push(diagram.id);
	return diagram.id;
}

async function approveViaFakeMessage(
	diagramId: number,
	proposal: Proposal,
): Promise<Record<string, unknown>> {
	const conv = await prisma.ai_conversations.create({
		data: { diagram_id: diagramId, user_id: 1, title: "linked-diagram-test" },
	});
	const msg = await prisma.ai_messages.create({
		data: {
			conversation_id: conv.id,
			role: "assistant",
			content: "test",
			proposals: [proposal] as unknown as object,
		},
	});
	return approveProposal(
		{ id: msg.id, proposals: [proposal] },
		proposal.id,
		diagramId,
		1,
	);
}

beforeAll(async () => {
	const product = await prisma.products.create({
		data: {
			name: "bun-test-linked-diagram-product",
			users: { connect: { id: 1 } },
		},
	});
	productId = product.id;
});

afterAll(async () => {
	await prisma.ai_messages
		.deleteMany({
			where: { ai_conversations: { diagram_id: { in: diagramIds } } },
		})
		.catch(() => {});
	await prisma.ai_conversations
		.deleteMany({ where: { diagram_id: { in: diagramIds } } })
		.catch(() => {});
	await prisma.diagrams
		.deleteMany({ where: { product_id: productId } })
		.catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
});

describe("proposeCreateLinkedDiagram — validation", () => {
	test("rejects a parent_element_id that isn't real", async () => {
		const diagramId = await makeDiagram({
			nodes: [{ id: "api", data: { label: "API", type: "process" } }],
			edges: [],
		});
		const d = deps(diagramId);
		const result = await createLinkedDiagram(d, {
			parent_element_id: "ghost",
			diagram_name: "API — Internals",
			elements: [{ id: "gw", label: "Gateway", type: "process" }],
			flows: [],
			reasoning: "test",
		});
		expect(result).toContain("Error");
		expect(result).toContain("ghost");
		expect(d.proposals).toHaveLength(0);
	});

	test("rejects a boundary as the drill-down target", async () => {
		const diagramId = await makeDiagram({
			nodes: [{ id: "vpc", data: { label: "VPC", type: "boundary" } }],
			edges: [],
		});
		const d = deps(diagramId);
		const result = await createLinkedDiagram(d, {
			parent_element_id: "vpc",
			diagram_name: "VPC — Internals",
			elements: [{ id: "x", label: "X", type: "process" }],
			flows: [],
			reasoning: "test",
		});
		expect(result).toContain("Error");
		expect(result).toContain("boundary");
		expect(d.proposals).toHaveLength(0);
	});
});

describe("proposeCreateLinkedDiagram — not yet linked (create) vs already linked (update)", () => {
	test("no existing link -> proposal has no target_diagram_id (approval creates a new diagram)", async () => {
		const diagramId = await makeDiagram({
			nodes: [{ id: "api", data: { label: "Payment API", type: "process" } }],
			edges: [],
		});
		const d = deps(diagramId);
		const result = await createLinkedDiagram(d, {
			parent_element_id: "api",
			diagram_name: "Payment API — Internals",
			elements: [
				{ id: "gateway", label: "Gateway", type: "process" },
				{ id: "vault", label: "Token Vault", type: "datastore" },
			],
			flows: [{ from: "gateway", to: "vault", label: "Store token" }],
			reasoning: "test",
		});
		expect(result).toContain("diagram_proposal_id");
		expect(d.proposals).toHaveLength(1);
		const p = d.proposals[0] as Proposal;
		expect(p.type).toBe("create_linked_diagram");
		expect(p.element_id).toBe("api");
		expect(p.target_diagram_id).toBeUndefined();
		expect(p.diagram_nodes).toHaveLength(2);
	});

	test("already linked -> reconciles against the LINKED diagram's real content, proposal carries target_diagram_id", async () => {
		const parentDiagramId = await makeDiagram({
			nodes: [{ id: "api", data: { label: "Payment API", type: "process" } }],
			edges: [],
		});
		const linkedDiagramId = await makeDiagram({
			nodes: [
				{
					id: "gateway",
					data: { label: "Gateway", type: "process" },
					position: { x: 0, y: 0 },
					width: 96,
					height: 96,
				},
			],
			edges: [],
		});
		// Link api -> linkedDiagramId directly, simulating an earlier approval.
		await prisma.diagrams.update({
			where: { id: parentDiagramId },
			data: {
				diagram_data: {
					nodes: [
						{
							id: "api",
							data: {
								label: "Payment API",
								type: "process",
								linkedDiagramId,
							},
						},
					],
					edges: [],
				},
			},
		});

		// get_linked_diagram_context should see the linked diagram's real content.
		const ctx = (await getLinkedDiagramContext(deps(parentDiagramId), {
			element_id: "api",
		})) as { elements: { id: string }[] };
		expect(ctx.elements.map((e) => e.id)).toContain("gateway");

		const d = deps(parentDiagramId);
		await createLinkedDiagram(d, {
			parent_element_id: "api",
			diagram_name: "ignored — already linked",
			elements: [
				{ id: "gateway", label: "Gateway (renamed)", type: "process" },
				{ id: "vault", label: "Token Vault", type: "datastore" },
			],
			flows: [{ from: "gateway", to: "vault", label: "Store token" }],
			reasoning: "test",
		});
		const p = d.proposals[0] as Proposal;
		expect(p.target_diagram_id).toBe(linkedDiagramId);
		// "gateway" already exists in the linked diagram -> update, not a new node.
		expect(p.diagram_nodes).toHaveLength(1);
		expect(p.diagram_nodes?.[0]?.id).toBe("vault");
		expect(p.diagram_node_updates).toHaveLength(1);
		expect(p.diagram_node_updates?.[0]?.id).toBe("gateway");
		expect(p.diagram_node_updates?.[0]?.data.label).toBe("Gateway (renamed)");
	});

	test("get_linked_diagram_context on an unlinked element returns an error, not a crash", async () => {
		const diagramId = await makeDiagram({
			nodes: [{ id: "api", data: { label: "API", type: "process" } }],
			edges: [],
		});
		const ctx = (await getLinkedDiagramContext(deps(diagramId), {
			element_id: "api",
		})) as { error?: string };
		expect(ctx.error).toBeTruthy();
	});
});

describe("approveProposal — create_linked_diagram writes", () => {
	test("no target_diagram_id -> creates a brand-new diagram and links the parent element", async () => {
		const parentDiagramId = await makeDiagram({
			nodes: [{ id: "api", data: { label: "Payment API", type: "process" } }],
			edges: [],
		});
		const proposal: Proposal = {
			id: "prop_ldia_test0001",
			type: "create_linked_diagram",
			element_id: "api",
			element_type: "process",
			name: "Payment API — Internals",
			reasoning: "test",
			diagram_nodes: [
				{
					id: "gateway",
					type: "custom",
					position: { x: 80, y: 80 },
					data: { label: "Gateway", type: "process" },
					zIndex: 10,
				},
			],
			diagram_edges: [],
			status: "pending",
		};
		const result = await approveViaFakeMessage(parentDiagramId, proposal);
		expect(result.type).toBe("create_linked_diagram");
		expect(result.created).toBe(true);
		const newDiagramId = result.diagram_id as number;
		diagramIds.push(newDiagramId); // so afterAll cleans it up too

		const newDiagram = await prisma.diagrams.findUniqueOrThrow({
			where: { id: newDiagramId },
		});
		expect(newDiagram.name).toBe("Payment API — Internals");
		const newData = newDiagram.diagram_data as { nodes: { id: string }[] };
		expect(newData.nodes.map((n) => n.id)).toEqual(["gateway"]);

		const parentDiagram = await prisma.diagrams.findUniqueOrThrow({
			where: { id: parentDiagramId },
		});
		const parentData = parentDiagram.diagram_data as {
			nodes: { id: string; data: { linkedDiagramId?: number } }[];
		};
		const apiNode = parentData.nodes.find((n) => n.id === "api");
		expect(apiNode?.data.linkedDiagramId).toBe(newDiagramId);
	});

	test("with target_diagram_id -> reconciles into the existing linked diagram, doesn't create a second one", async () => {
		const parentDiagramId = await makeDiagram({
			nodes: [
				{
					id: "api",
					data: {
						label: "Payment API",
						type: "process",
						linkedDiagramId: 0, // placeholder, set below once linkedDiagramId exists
					},
				},
			],
			edges: [],
		});
		const linkedDiagramId = await makeDiagram({
			nodes: [{ id: "gateway", data: { label: "Gateway", type: "process" } }],
			edges: [],
		});
		await prisma.diagrams.update({
			where: { id: parentDiagramId },
			data: {
				diagram_data: {
					nodes: [
						{
							id: "api",
							data: {
								label: "Payment API",
								type: "process",
								linkedDiagramId,
							},
						},
					],
					edges: [],
				},
			},
		});

		const diagramCountBefore = await prisma.diagrams.count({
			where: { product_id: productId },
		});

		const proposal: Proposal = {
			id: "prop_ldia_test0002",
			type: "create_linked_diagram",
			element_id: "api",
			element_type: "process",
			name: "ignored on update",
			reasoning: "test",
			target_diagram_id: linkedDiagramId,
			diagram_nodes: [
				{
					id: "vault",
					type: "custom",
					position: { x: 80, y: 80 },
					data: { label: "Token Vault", type: "datastore" },
					zIndex: 10,
				},
			],
			diagram_edges: [],
			status: "pending",
		};
		const result = await approveViaFakeMessage(parentDiagramId, proposal);
		expect(result.diagram_id).toBe(linkedDiagramId);
		expect(result.created).toBe(false);

		const diagramCountAfter = await prisma.diagrams.count({
			where: { product_id: productId },
		});
		expect(diagramCountAfter).toBe(diagramCountBefore); // no new diagram row

		const updated = await prisma.diagrams.findUniqueOrThrow({
			where: { id: linkedDiagramId },
		});
		const updatedData = updated.diagram_data as { nodes: { id: string }[] };
		expect(updatedData.nodes.map((n) => n.id).sort()).toEqual([
			"gateway",
			"vault",
		]);
	});
});
