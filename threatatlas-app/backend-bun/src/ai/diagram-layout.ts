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
	/** id of the boundary node this element sits inside, if any — lets the boundary box tightly wrap only its real members instead of everything on the canvas. */
	boundaryId?: string;
	/** Directly reachable from the public internet — independent of boundary membership; see propose_diagram_creation's schema doc for the full rationale. */
	internetFacing?: boolean;
}

export interface LayoutInputEdge {
	source: string;
	target: string;
	label?: string;
	protocol?: string;
	encrypted?: boolean;
	dataTags?: string[];
}

export interface LayoutOutputNode {
	id: string;
	type: "custom";
	position: { x: number; y: number };
	data: { label: string; type: DfdNodeType; internetFacing?: boolean };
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

const ROW_SPACING = 140;
const MARGIN_X = 80;
const MARGIN_Y = 80;
// A "hub" node fanning out to many same-rank children (e.g. one API talking to
// half a dozen datastores) used to stack all of them in a single tall column.
// Wrap into a grid instead: at most this many rows before starting a new
// sub-column within the same rank.
const MAX_ROWS_PER_SUBCOLUMN = 3;
const SUBCOLUMN_SPACING = 220;
// Extra horizontal gap between the last sub-column of one rank and the first
// sub-column of the next, on top of SUBCOLUMN_SPACING — keeps ranks visually
// distinct instead of blurring into one continuous grid.
const RANK_GAP = 80;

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

	const sortedRanks = [...byRank.entries()].sort((a, b) => a[0] - b[0]);

	// Pass 1: how many sub-columns each rank needs (large fan-outs wrap into a
	// grid instead of one tall column), and the cumulative x offset that gives
	// each rank — so a wide rank pushes every rank after it further right
	// instead of overlapping.
	const rankBaseX = new Map<number, number>();
	let cursorX = MARGIN_X;
	for (const [rank, bucket] of sortedRanks) {
		rankBaseX.set(rank, cursorX);
		const numSubColumns = Math.max(1, Math.ceil(bucket.length / MAX_ROWS_PER_SUBCOLUMN));
		cursorX += numSubColumns * SUBCOLUMN_SPACING + RANK_GAP;
	}

	const outNodes: LayoutOutputNode[] = [];
	// Per-boundary bounding box, computed from the actual positions of its declared
	// members only — an element with no `boundaryId` is never wrapped by any box,
	// so `crosses_boundary` (computed downstream in get_diagram_context) reflects
	// what the model actually said, not an accident of a single catch-all backdrop.
	const boundaryBounds = new Map<string, { minX: number; minY: number; maxX: number; maxY: number }>();

	for (const [rank, bucket] of sortedRanks) {
		const baseX = rankBaseX.get(rank) ?? MARGIN_X;
		bucket.forEach((n, i) => {
			const size = FIXED[n.type as Exclude<DfdNodeType, "boundary">] ?? FIXED.external;
			const subColumn = Math.floor(i / MAX_ROWS_PER_SUBCOLUMN);
			const subRow = i % MAX_ROWS_PER_SUBCOLUMN;
			const x = baseX + subColumn * SUBCOLUMN_SPACING;
			const y = MARGIN_Y + subRow * ROW_SPACING;
			outNodes.push({
				id: n.id,
				type: "custom",
				position: { x, y },
				data: {
					label: n.label,
					type: n.type,
					...(n.internetFacing !== undefined && { internetFacing: n.internetFacing }),
				},
				zIndex: 10,
			});
			if (n.boundaryId) {
				const b = boundaryBounds.get(n.boundaryId) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
				b.minX = Math.min(b.minX, x);
				b.minY = Math.min(b.minY, y);
				b.maxX = Math.max(b.maxX, x + size.w);
				b.maxY = Math.max(b.maxY, y + size.h);
				boundaryBounds.set(n.boundaryId, b);
			}
		});
	}

	const pad = 60;
	boundaries.forEach((b, i) => {
		const bounds = boundaryBounds.get(b.id);
		if (bounds) {
			outNodes.unshift({
				id: b.id,
				type: "custom",
				position: { x: bounds.minX - pad, y: bounds.minY - pad },
				data: { label: b.label, type: "boundary" },
				zIndex: -1,
				width: Math.max(bounds.maxX - bounds.minX + pad * 2, 200),
				height: Math.max(bounds.maxY - bounds.minY + pad * 2, 150),
			});
		} else {
			// No element declared membership in this boundary — place an empty
			// placeholder box rather than silently dropping it.
			outNodes.push({
				id: b.id,
				type: "custom",
				position: { x: MARGIN_X, y: MARGIN_Y + i * 20 },
				data: { label: b.label, type: "boundary" },
				zIndex: -1,
				width: 200,
				height: 150,
			});
		}
	});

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
			data: {
				...(e.protocol !== undefined && { protocol: e.protocol }),
				...(e.encrypted !== undefined && { encrypted: e.encrypted }),
				...(e.dataTags !== undefined && e.dataTags.length > 0 && { dataTags: e.dataTags }),
			},
		};
	});

	return { nodes: outNodes, edges: outEdges };
}
