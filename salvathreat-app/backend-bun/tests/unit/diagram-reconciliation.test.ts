/**
 * Diagram-creation RECONCILIATION against an existing diagram, instead of a
 * blind append — needed so a pipeline that re-runs the agent over updated
 * documentation for a system already (partly or fully) modeled can update
 * matching elements and remove ones that are genuinely gone, rather than
 * duplicating everything on every run. Pure DB logic (proposeDiagramCreation
 * / proposeDiagramRemoval + their approval writes), no LLM needed.
 *
 * Each test creates its own diagram with the initial state it needs (per
 * this file's own established convention — see component-template-context
 * .test.ts) rather than mutating one shared diagram, so tests can't bleed
 * into each other.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	type Proposal,
	proposeDiagramCreation,
	proposeDiagramRemoval,
	type ToolDeps,
} from "../../src/ai/tools";
import { prisma } from "../../src/database";
import { approveProposal } from "../../src/services/ai-service";

let productId: number;
const diagramIds: number[] = [];

/**
 * `proposeDiagramCreation`'s TypeBox param schema unions node types via
 * `Type.Union(NODE_TYPES.map(Type.Literal))` — a runtime array, not a tuple —
 * which makes TypeBox's `Static<...>` resolve that field to `never` for a
 * literal object TypeScript can see through directly (every real call site
 * avoids this by casting from `unknown`, since tool args always arrive as
 * parsed JSON). This test file's literals are just as untyped at runtime, so
 * it takes the same `unknown` detour rather than fighting the inference.
 */
function createDiagram(
	d: ToolDeps,
	args: unknown,
): ReturnType<typeof proposeDiagramCreation> {
	return proposeDiagramCreation(
		d,
		args as Parameters<typeof proposeDiagramCreation>[1],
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
			name: "bun-test-diagram-reconciliation",
			products: { connect: { id: productId } },
			users: { connect: { id: 1 } },
			diagram_data: data as object,
		},
	});
	diagramIds.push(diagram.id);
	return diagram.id;
}

async function getDiagramData(diagramId: number): Promise<{
	nodes: Record<string, unknown>[];
	edges: Record<string, unknown>[];
}> {
	const diagram = await prisma.diagrams.findUniqueOrThrow({
		where: { id: diagramId },
	});
	return diagram.diagram_data as {
		nodes: Record<string, unknown>[];
		edges: Record<string, unknown>[];
	};
}

async function approveViaFakeMessage(
	diagramId: number,
	proposal: Proposal,
): Promise<Record<string, unknown>> {
	const conv = await prisma.ai_conversations.create({
		data: { diagram_id: diagramId, user_id: 1, title: "recon-test" },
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
			name: "bun-test-diagram-reconciliation-product",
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

describe("proposeDiagramCreation — reconciliation against an existing diagram", () => {
	test("brand-new diagram: every element becomes a fresh node, no updates recorded", async () => {
		const diagramId = await makeDiagram({ nodes: [], edges: [] });
		const d = deps(diagramId);
		const result = await createDiagram(d, {
			elements: [
				{ id: "web", label: "Web App", type: "process" },
				{ id: "db", label: "Postgres", type: "datastore" },
			],
			flows: [{ from: "web", to: "db", label: "Reads/writes" }],
		});
		expect(result).toContain("diagram_proposal_id");
		expect(d.proposals).toHaveLength(1);
		const p = d.proposals[0] as Proposal;
		expect(p.diagram_nodes).toHaveLength(2);
		expect(p.diagram_node_updates ?? []).toHaveLength(0);
		expect(p.diagram_edges).toHaveLength(1);
	});

	test("a brand-new boundary and its members get a real parentId (React Flow contract), not just visually-overlapping coordinates", async () => {
		const diagramId = await makeDiagram({ nodes: [], edges: [] });
		const d = deps(diagramId);
		await createDiagram(d, {
			elements: [
				{ id: "vpc", label: "VPC", type: "boundary" },
				{ id: "api", label: "API", type: "process", boundary_id: "vpc" },
			],
			flows: [],
		});
		const p = d.proposals[0] as Proposal;
		const vpc = p.diagram_nodes?.find((n) => n.id === "vpc");
		const api = p.diagram_nodes?.find((n) => n.id === "api");
		expect(vpc?.parentId).toBeUndefined(); // top-level boundary has no parent of its own
		expect(api?.parentId).toBe("vpc");
		expect(api?.extent).toBe("parent");
		// Position must be relative to the boundary now, not an absolute
		// canvas coordinate — bounded by the boundary's own width/height.
		expect(api?.position.x ?? -1).toBeGreaterThanOrEqual(0);
		expect(api?.position.x ?? Number.POSITIVE_INFINITY).toBeLessThan(
			vpc?.width ?? Number.POSITIVE_INFINITY,
		);
	});

	test("re-describing an element under its existing real id UPDATES it instead of duplicating", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{
					id: "web",
					data: { label: "Web App", type: "process" },
					position: { x: 0, y: 0 },
					width: 96,
					height: 96,
				},
			],
			edges: [],
		});
		const d = deps(diagramId);
		await createDiagram(d, {
			elements: [
				{
					id: "web",
					label: "Web App (updated)",
					type: "process",
					internet_facing: true,
				},
				{ id: "api", label: "New API", type: "process" },
			],
			flows: [{ from: "web", to: "api", label: "Calls" }],
		});
		const p = d.proposals[0] as Proposal;
		// Only the genuinely new element is a fresh node.
		expect(p.diagram_nodes).toHaveLength(1);
		expect(p.diagram_nodes?.[0]?.id).toBe("api");
		expect(p.diagram_node_updates).toHaveLength(1);
		expect(p.diagram_node_updates?.[0]?.id).toBe("web");
		expect(p.diagram_node_updates?.[0]?.data.label).toBe("Web App (updated)");
		expect(p.diagram_edges).toHaveLength(1);
	});

	test("a flow may reference an existing untouched element without resending it", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{
					id: "web",
					data: { label: "Web App", type: "process" },
					position: { x: 0, y: 0 },
					width: 96,
					height: 96,
				},
			],
			edges: [],
		});
		const d = deps(diagramId);
		const result = await createDiagram(d, {
			elements: [{ id: "cache", label: "Redis", type: "datastore" }],
			flows: [{ from: "web", to: "cache", label: "Reads/writes" }],
		});
		expect(result).toContain("diagram_proposal_id");
		const p = d.proposals[0] as Proposal;
		expect(p.diagram_edges).toHaveLength(1);
		expect(p.diagram_edges?.[0]?.source).toBe("web");
		expect(p.diagram_edges?.[0]?.target).toBe("cache");
	});

	test("re-declaring an existing flow (same source/target) is an edge UPDATE, not a duplicate", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{
					id: "web",
					data: { label: "Web App", type: "process" },
					position: { x: 0, y: 0 },
					width: 96,
					height: 96,
				},
				{
					id: "db",
					data: { label: "Postgres", type: "datastore" },
					position: { x: 200, y: 0 },
					width: 140,
					height: 40,
				},
			],
			edges: [
				{ id: "e1", source: "web", target: "db", data: { protocol: "jdbc" } },
			],
		});
		const d = deps(diagramId);
		await createDiagram(d, {
			elements: [
				{ id: "web", label: "Web App", type: "process" },
				{ id: "db", label: "Postgres", type: "datastore" },
			],
			flows: [
				{ from: "web", to: "db", label: "Reads/writes", encrypted: true },
			],
		});
		const p = d.proposals[0] as Proposal;
		expect(p.diagram_edges ?? []).toHaveLength(0);
		expect(p.diagram_edge_updates).toHaveLength(1);
		expect(p.diagram_edge_updates?.[0]?.source).toBe("web");
		expect(p.diagram_edge_updates?.[0]?.data.encrypted).toBe(true);
	});

	test("a new element placed into an EXISTING boundary is positioned inside it and grows the boundary", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{
					id: "vpc",
					data: { label: "VPC", type: "boundary" },
					position: { x: 0, y: 0 },
					width: 200,
					height: 150,
				},
			],
			edges: [],
		});
		const d = deps(diagramId);
		await createDiagram(d, {
			elements: [
				{ id: "worker", label: "Worker", type: "process", boundary_id: "vpc" },
			],
			flows: [],
		});
		const p = d.proposals[0] as Proposal;
		expect(p.diagram_nodes).toHaveLength(1);
		// "vpc" sits at (0,0), so relative-to-parent and absolute coincide here
		// numerically — the real assertion is the parent link itself.
		expect(p.diagram_nodes?.[0]?.position.y).toBeGreaterThan(150);
		expect(p.diagram_nodes?.[0]?.parentId).toBe("vpc");
		expect(p.diagram_nodes?.[0]?.extent).toBe("parent");
		expect(p.diagram_node_updates).toHaveLength(1);
		expect(p.diagram_node_updates?.[0]?.id).toBe("vpc");
		expect(p.diagram_node_updates?.[0]?.height ?? 0).toBeGreaterThan(150);
	});

	test("an EXISTING element with a boundary_id different from its current one is moved into that existing boundary", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{
					id: "vpc-a",
					data: { label: "VPC A", type: "boundary" },
					position: { x: 0, y: 0 },
					width: 200,
					height: 150,
				},
				{
					id: "vpc-b",
					data: { label: "VPC B", type: "boundary" },
					position: { x: 400, y: 0 },
					width: 200,
					height: 150,
				},
				{
					// Geometrically inside vpc-a today.
					id: "worker",
					data: { label: "Worker", type: "process" },
					position: { x: 40, y: 40 },
					width: 96,
					height: 96,
				},
			],
			edges: [],
		});
		const d = deps(diagramId);
		await createDiagram(d, {
			elements: [
				{
					id: "worker",
					label: "Worker",
					type: "process",
					boundary_id: "vpc-b",
				},
			],
			flows: [],
		});
		const p = d.proposals[0] as Proposal;
		// No brand-new node — "worker" already exists, this is a move.
		expect(p.diagram_nodes ?? []).toHaveLength(0);
		const workerUpdate = p.diagram_node_updates?.find((u) => u.id === "worker");
		expect(workerUpdate).toBeTruthy();
		// x/y are relative to the new parent boundary's own position (React
		// Flow's contract for a parented node), not an absolute canvas
		// coordinate — vpc-b sits at x=400 but "worker"'s offset inside it is
		// small regardless of where vpc-b itself is on the canvas.
		expect(workerUpdate?.parentId).toBe("vpc-b");
		expect(workerUpdate?.x).toBeGreaterThanOrEqual(0);
		expect(workerUpdate?.x).toBeLessThan(200);
		expect(workerUpdate?.y).toBeGreaterThan(150);
		const vpcBUpdate = p.diagram_node_updates?.find((u) => u.id === "vpc-b");
		expect(vpcBUpdate?.height ?? 0).toBeGreaterThan(150); // grew to fit the moved-in member
	});

	test("re-describing an EXISTING element with the SAME boundary_id it already sits in doesn't move it", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{
					id: "vpc",
					data: { label: "VPC", type: "boundary" },
					position: { x: 0, y: 0 },
					width: 200,
					height: 150,
				},
				{
					id: "worker",
					data: { label: "Worker", type: "process" },
					position: { x: 40, y: 40 },
					width: 96,
					height: 96,
				},
			],
			edges: [],
		});
		const d = deps(diagramId);
		await createDiagram(d, {
			elements: [
				{
					id: "worker",
					label: "Worker (renamed)",
					type: "process",
					boundary_id: "vpc",
				},
			],
			flows: [],
		});
		const p = d.proposals[0] as Proposal;
		const workerUpdate = p.diagram_node_updates?.find((u) => u.id === "worker");
		expect(workerUpdate?.data.label).toBe("Worker (renamed)");
		expect(workerUpdate?.x).toBeUndefined();
		expect(workerUpdate?.y).toBeUndefined();
		expect(p.diagram_node_updates?.find((u) => u.id === "vpc")).toBeUndefined();
	});

	test("a flow to a genuinely unknown id (not new, not existing) is still rejected", async () => {
		const diagramId = await makeDiagram({ nodes: [], edges: [] });
		const d = deps(diagramId);
		const result = await createDiagram(d, {
			elements: [{ id: "web", label: "Web App", type: "process" }],
			flows: [{ from: "web", to: "ghost", label: "?" }],
		});
		expect(result).toContain("Error: flow(s) reference unknown element id(s)");
		expect(d.proposals).toHaveLength(0);
	});
});

describe("propose_diagram_removal", () => {
	test("rejects an id that isn't actually on the diagram", async () => {
		const diagramId = await makeDiagram({
			nodes: [{ id: "web", data: { label: "Web App", type: "process" } }],
			edges: [],
		});
		const d = deps(diagramId);
		const result = await proposeDiagramRemoval(d, {
			node_ids: ["ghost"],
			reasoning: "gone",
		});
		expect(result).toContain("Error: unknown element id(s)");
		expect(d.proposals).toHaveLength(0);
	});

	test("registers a removal proposal for a real existing id", async () => {
		const diagramId = await makeDiagram({
			nodes: [{ id: "web", data: { label: "Web App", type: "process" } }],
			edges: [],
		});
		const d = deps(diagramId);
		const result = await proposeDiagramRemoval(d, {
			node_ids: ["web"],
			reasoning: "no longer in the docs",
		});
		expect(result).toContain("diagram_removal_proposal_id");
		expect(d.proposals).toHaveLength(1);
		expect(d.proposals[0]?.diagram_node_removals).toEqual(["web"]);
	});

	test("skips a duplicate removal proposal for the same id", async () => {
		const diagramId = await makeDiagram({
			nodes: [{ id: "web", data: { label: "Web App", type: "process" } }],
			edges: [],
		});
		const d = deps(diagramId);
		await proposeDiagramRemoval(d, { node_ids: ["web"], reasoning: "first" });
		const result = await proposeDiagramRemoval(d, {
			node_ids: ["web"],
			reasoning: "second",
		});
		expect(result).toContain("Skipped");
		expect(d.proposals).toHaveLength(1);
	});
});

describe("approveProposal — create_diagram / remove_diagram_node reconciliation writes", () => {
	test("approving a create_diagram proposal with node updates merges in place, doesn't duplicate", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{
					id: "web",
					data: { label: "Web App", type: "process" },
					position: { x: 5, y: 7 },
					width: 96,
					height: 96,
				},
			],
			edges: [],
		});
		const proposal: Proposal = {
			id: "prop_dia_test0001",
			type: "create_diagram",
			element_id: "__diagram__",
			element_type: "diagram",
			name: "1 new, 1 updated",
			description: "",
			reasoning: "test",
			diagram_nodes: [
				{
					id: "db",
					type: "custom",
					position: { x: 300, y: 0 },
					data: { label: "Postgres", type: "datastore" },
					zIndex: 10,
				},
			],
			diagram_edges: [
				{
					id: "ai-edge-web-db-0",
					source: "web",
					target: "db",
					sourceHandle: "source-right",
					targetHandle: "target-left",
					animated: true,
					label: "Reads/writes",
					type: "custom",
					data: {},
				},
			],
			diagram_node_updates: [{ id: "web", data: { internetFacing: true } }],
			status: "pending",
		};
		const result = await approveViaFakeMessage(diagramId, proposal);
		expect(result.type).toBe("create_diagram");

		const data = await getDiagramData(diagramId);
		expect(data.nodes).toHaveLength(2);
		const webNode = data.nodes.find((n) => n.id === "web") as {
			data: { internetFacing?: boolean };
			position: { x: number; y: number };
		};
		expect(webNode.data.internetFacing).toBe(true);
		expect(webNode.position).toEqual({ x: 5, y: 7 }); // untouched by the update
		expect(data.nodes.find((n) => n.id === "db")).toBeTruthy();
	});

	test("approving a remove_diagram_node proposal deletes the node and any edge touching it", async () => {
		const diagramId = await makeDiagram({
			nodes: [
				{ id: "web", data: { label: "Web App", type: "process" } },
				{ id: "db", data: { label: "Postgres", type: "datastore" } },
			],
			edges: [{ id: "e1", source: "web", target: "db", data: {} }],
		});
		const proposal: Proposal = {
			id: "prop_rmdia_test0001",
			type: "remove_diagram_node",
			element_id: "__diagram__",
			element_type: "diagram",
			name: "Remove 1 element",
			description: "db",
			reasoning: "no longer described",
			diagram_node_removals: ["db"],
			status: "pending",
		};
		const result = await approveViaFakeMessage(diagramId, proposal);
		expect(result.type).toBe("remove_diagram_node");

		const data = await getDiagramData(diagramId);
		expect(data.nodes.find((n) => n.id === "db")).toBeUndefined();
		expect(data.nodes.find((n) => n.id === "web")).toBeTruthy();
		expect(data.edges).toHaveLength(0);
	});
});
