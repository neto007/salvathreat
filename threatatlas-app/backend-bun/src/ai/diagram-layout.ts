/**
 * Simple layered auto-layout for diagram content proposed by the AI agent —
 * the LLM supplies node/edge topology only (ids, types, labels, who connects
 * to whom); it cannot be trusted to invent x/y coordinates, so this computes
 * them server-side before the proposal is shown to the user.
 *
 * No layout library dependency (no dagre/elkjs anywhere in this repo) — a
 * plain BFS-rank layered layout is enough for the DFDs this produces, which
 * are typically a few dozen elements at most.
 *
 * Node sizes mirror `frontend/src/components/ImportDrawioButton.tsx`'s
 * `FIXED` constant so AI-generated diagrams look consistent with imported
 * ones (process = circle, datastore/external = pill).
 */

export type DfdNodeType = "process" | "datastore" | "external" | "boundary";

export interface LayoutInputNode {
	id: string;
	label: string;
	type: DfdNodeType;
}

export interface LayoutInputEdge {
	source: string;
	target: string;
	label?: string;
}

export interface LayoutOutputNode {
	id: string;
	type: "custom";
	position: { x: number; y: number };
	data: { label: string; type: DfdNodeType };
	zIndex: number;
	width?: number;
	height?: number;
}

export interface LayoutOutputEdge {
	id: string;
	source: string;
	target: string;
	sourceHandle: string;
	targetHandle: string;
	animated: boolean;
	label: string;
	type: "custom";
	data: Record<string, unknown>;
}

const FIXED: Record<Exclude<DfdNodeType, "boundary">, { w: number; h: number }> = {
	process: { w: 96, h: 96 },
	datastore: { w: 140, h: 40 },
	external: { w: 120, h: 44 },
};

const COLUMN_SPACING = 260;
const ROW_SPACING = 140;
const MARGIN_X = 80;
const MARGIN_Y = 80;

/** BFS rank: distance from the nearest node with no incoming edge. Cycles and disconnected nodes land in rank 0. */
function computeRanks(nodes: LayoutInputNode[], edges: LayoutInputEdge[]): Map<string, number> {
	const ids = new Set(nodes.map((n) => n.id));
	const incoming = new Map<string, number>();
	const adjacency = new Map<string, string[]>();
	for (const id of ids) {
		incoming.set(id, 0);
		adjacency.set(id, []);
	}
	for (const e of edges) {
		if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) continue;
		incoming.set(e.target, (incoming.get(e.target) ?? 0) + 1);
		adjacency.get(e.source)?.push(e.target);
	}

	const ranks = new Map<string, number>();
	const queue: string[] = [];
	for (const id of ids) {
		if ((incoming.get(id) ?? 0) === 0) {
			ranks.set(id, 0);
			queue.push(id);
		}
	}
	// Every node had incoming edges (a cycle) — seed with the first node so BFS still runs.
	const firstNode = nodes[0];
	if (queue.length === 0 && firstNode) {
		ranks.set(firstNode.id, 0);
		queue.push(firstNode.id);
	}

	let head = 0;
	while (head < queue.length) {
		const current = queue[head++] as string;
		const currentRank = ranks.get(current) ?? 0;
		for (const next of adjacency.get(current) ?? []) {
			const candidate = currentRank + 1;
			if (!ranks.has(next) || candidate > (ranks.get(next) ?? 0)) {
				ranks.set(next, candidate);
				queue.push(next);
			}
		}
	}

	// Anything still unranked (isolated nodes, or nodes only reachable via a cycle) → rank 0.
	for (const id of ids) if (!ranks.has(id)) ranks.set(id, 0);
	return ranks;
}

export function computeAutoLayout(
	nodes: LayoutInputNode[],
	edges: LayoutInputEdge[],
): { nodes: LayoutOutputNode[]; edges: LayoutOutputEdge[] } {
	const nonBoundary = nodes.filter((n) => n.type !== "boundary");
	const boundaries = nodes.filter((n) => n.type === "boundary");

	const ranks = computeRanks(nonBoundary, edges);
	const byRank = new Map<number, LayoutInputNode[]>();
	for (const n of nonBoundary) {
		const r = ranks.get(n.id) ?? 0;
		const bucket = byRank.get(r) ?? [];
		bucket.push(n);
		byRank.set(r, bucket);
	}

	const outNodes: LayoutOutputNode[] = [];
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	for (const [rank, bucket] of [...byRank.entries()].sort((a, b) => a[0] - b[0])) {
		bucket.forEach((n, row) => {
			const size = FIXED[n.type as Exclude<DfdNodeType, "boundary">] ?? FIXED.external;
			const x = MARGIN_X + rank * COLUMN_SPACING;
			const y = MARGIN_Y + row * ROW_SPACING;
			outNodes.push({
				id: n.id,
				type: "custom",
				position: { x, y },
				data: { label: n.label, type: n.type },
				zIndex: 10,
			});
			minX = Math.min(minX, x);
			minY = Math.min(minY, y);
			maxX = Math.max(maxX, x + size.w);
			maxY = Math.max(maxY, y + size.h);
		});
	}

	// Boundaries: one generous box behind everything, sized to fit the elements it "contains"
	// is intentionally not modeled here (the AI doesn't tell us containment) — place a single
	// backdrop box spanning the whole layout so a boundary the model proposes is still visible.
	if (boundaries.length > 0 && outNodes.length > 0) {
		const pad = 60;
		boundaries.forEach((b, i) => {
			outNodes.unshift({
				id: b.id,
				type: "custom",
				position: { x: minX - pad, y: minY - pad - i * 20 },
				data: { label: b.label, type: "boundary" },
				zIndex: -1,
				width: Math.max(maxX - minX + pad * 2, 200),
				height: Math.max(maxY - minY + pad * 2, 150),
			});
		});
	} else {
		for (const b of boundaries) {
			outNodes.push({
				id: b.id,
				type: "custom",
				position: { x: MARGIN_X, y: MARGIN_Y },
				data: { label: b.label, type: "boundary" },
				zIndex: -1,
				width: 200,
				height: 150,
			});
		}
	}

	const nodeById = new Map(outNodes.map((n) => [n.id, n]));
	const outEdges: LayoutOutputEdge[] = edges.map((e, i) => {
		const src = nodeById.get(e.source);
		const tgt = nodeById.get(e.target);
		let sourceHandle = "source-right";
		let targetHandle = "target-left";
		if (src && tgt) {
			const dx = tgt.position.x - src.position.x;
			const dy = tgt.position.y - src.position.y;
			if (Math.abs(dx) >= Math.abs(dy)) {
				sourceHandle = dx >= 0 ? "source-right" : "source-left";
				targetHandle = dx >= 0 ? "target-left" : "target-right";
			} else {
				sourceHandle = dy >= 0 ? "source-bottom" : "source-top";
				targetHandle = dy >= 0 ? "target-top" : "target-bottom";
			}
		}
		return {
			id: `ai-edge-${e.source}-${e.target}-${i}`,
			source: e.source,
			target: e.target,
			sourceHandle,
			targetHandle,
			animated: true,
			label: e.label ?? "Data Flow",
			type: "custom",
			data: {},
		};
	});

	return { nodes: outNodes, edges: outEdges };
}
