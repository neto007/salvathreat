/**
 * Auto-layout for diagram content proposed by the AI agent — the LLM
 * supplies node/edge topology only (ids, types, labels, who connects to
 * whom, and which boundary each element sits inside); it cannot be trusted
 * to invent x/y coordinates, so this computes them server-side before the
 * proposal is shown to the user.
 *
 * Uses `@dagrejs/dagre`'s compound-graph layout: trust boundaries are
 * "cluster" parent nodes (via `setParent`), which dagre lays out as
 * bounding boxes that tightly (and automatically) wrap their actual member
 * nodes — including NESTED boundaries (a boundary can itself have a
 * `boundaryId` pointing at another boundary, e.g. an outer "AWS Cloud"
 * account perimeter containing an inner "VPC" network boundary). This
 * replaces an earlier hand-rolled BFS-rank layout that could not express
 * nesting and needed fragile manual bounding-box math.
 *
 * (elkjs was tried first — it has the same compound-layout capability and
 * is the other common choice for this in the React Flow ecosystem — but its
 * only synchronous-worker code path hangs under Bun's `worker_threads` shim
 * as of Bun 1.3.12 / elkjs 0.12, so it isn't usable here. dagre has no
 * worker dependency and runs fine under Bun.)
 */
import dagre from "@dagrejs/dagre";

export type DfdNodeType = "process" | "datastore" | "external" | "boundary";

export interface LayoutInputNode {
	id: string;
	label: string;
	type: DfdNodeType;
	/** id of the boundary node this element sits inside, if any. For a `boundary`-type node itself, this nests it inside another (outer) boundary. */
	boundaryId?: string;
	/** Directly reachable from the public internet — independent of boundary membership; see propose_diagram_creation's schema doc for the full rationale. */
	internetFacing?: boolean;
	/** Data encrypted at rest — only meaningful for `datastore` elements. */
	encryptedAtRest?: boolean;
	/** Free-form technology slug (e.g. "aws-lambda", "postgresql") used to pick a real vendor/product icon on the canvas — cosmetic only, never used in threat analysis. */
	technology?: string;
}

export interface LayoutInputEdge {
	source: string;
	target: string;
	label?: string;
	protocol?: string;
	encrypted?: boolean;
	dataTags?: string[];
	authentication?: string;
	authorization?: string;
	/** Named data-asset catalog entries this flow carries (e.g. "Credit card number") — resolved to real `dataAssetIds` at proposal-approval time in `services/ai-service.ts` (matched by name, created if missing), never written to the catalog before the user approves. */
	dataAssetNames?: string[];
}

export interface LayoutOutputNode {
	id: string;
	type: "custom";
	position: { x: number; y: number };
	data: {
		label: string;
		type: DfdNodeType;
		internetFacing?: boolean;
		encryptedAtRest?: boolean;
		technology?: string;
	};
	zIndex: number;
	width?: number;
	height?: number;
	/**
	 * Real React Flow parent-child link — without this, an element sitting
	 * inside a boundary only *looks* contained (position happens to fall
	 * within the boundary's box); React Flow doesn't know they're related,
	 * so dragging the boundary leaves its "members" behind. Set together
	 * with `position` becoming relative to this parent's position (React
	 * Flow's own contract for parented nodes), never left as an absolute
	 * canvas coordinate once `parentId` is set.
	 */
	parentId?: string;
	/** Clamps the node's drag range to its parent boundary's box — paired with `parentId`. */
	extent?: "parent";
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

const FIXED: Record<
	Exclude<DfdNodeType, "boundary">,
	{ w: number; h: number }
> = {
	process: { w: 96, h: 96 },
	datastore: { w: 140, h: 40 },
	external: { w: 120, h: 44 },
};

// `datastore`/`external` node CSS (frontend/src/components/DiagramNode.tsx) is
// `min-w-[...]` with non-wrapping label text — the DOM box grows unbounded
// with the label length, it does NOT clip at `FIXED[type].w`. `process` is a
// true fixed-size circle (`w-24 h-24`) whose label wraps inside, so it never
// grows. Layout must use the real rendered width, not the fixed minimum, or
// long labels overlap neighboring nodes/boundary edges.
const CHAR_WIDTH_PX = 7.2; // approx glyph width for the label's text-sm/font-medium
const LABEL_OVERHEAD_PX = 56; // px-4 padding (32) + icon (16) + icon-label gap (8)

function estimateNodeSize(n: LayoutInputNode): { w: number; h: number } {
	const base =
		FIXED[n.type as Exclude<DfdNodeType, "boundary">] ?? FIXED.external;
	if (n.type === "process") return base;
	const estimatedWidth = Math.ceil(
		n.label.length * CHAR_WIDTH_PX + LABEL_OVERHEAD_PX,
	);
	return { w: Math.max(base.w, estimatedWidth), h: base.h };
}

/**
 * Shared `data` shape for a laid-out node — factored out so reconciliation
 * code in `tools.ts` (updating an EXISTING node's fields on approval,
 * without re-running the layout that would move it) builds the exact same
 * shape a fresh `computeAutoLayout` call would, instead of a second
 * hand-written copy silently drifting from this one.
 */
export function buildNodeData(n: LayoutInputNode): LayoutOutputNode["data"] {
	return {
		label: n.label,
		type: n.type,
		...(n.internetFacing !== undefined && { internetFacing: n.internetFacing }),
		...(n.encryptedAtRest !== undefined && {
			encryptedAtRest: n.encryptedAtRest,
		}),
		...(n.technology !== undefined && { technology: n.technology }),
	};
}

const NODE_SEP = 40; // gap between nodes in the same rank
const RANK_SEP = 100; // gap between ranks (the main flow direction)
const MARGIN_X = 80;
const MARGIN_Y = 80;
const EMPTY_BOUNDARY_SIZE = { w: 200, h: 150 };

/** Walks a boundary's `boundaryId` chain; true if it (transitively) contains itself. */
function isCyclicBoundary(
	id: string,
	parentOf: Map<string, string | undefined>,
): boolean {
	const seen = new Set<string>();
	let cur: string | undefined = id;
	while (cur) {
		if (seen.has(cur)) return true;
		seen.add(cur);
		cur = parentOf.get(cur);
	}
	return false;
}

/** Depth of a boundary in its nesting chain (0 = top-level, not inside any other boundary). */
function boundaryDepth(
	id: string,
	parentOf: Map<string, string | undefined>,
): number {
	let depth = 0;
	let cur = parentOf.get(id);
	while (cur) {
		depth++;
		cur = parentOf.get(cur);
	}
	return depth;
}

export function computeAutoLayout(
	nodes: LayoutInputNode[],
	edges: LayoutInputEdge[],
): { nodes: LayoutOutputNode[]; edges: LayoutOutputEdge[] } {
	const nonBoundary = nodes.filter((n) => n.type !== "boundary");
	const boundaries = nodes.filter((n) => n.type === "boundary");
	const boundaryParent = new Map<string, string | undefined>(
		boundaries.map((b) => [b.id, b.boundaryId]),
	);

	const g = new dagre.graphlib.Graph({ compound: true });
	g.setGraph({
		rankdir: "LR",
		nodesep: NODE_SEP,
		ranksep: RANK_SEP,
		marginx: MARGIN_X,
		marginy: MARGIN_Y,
	});
	g.setDefaultEdgeLabel(() => ({}));

	for (const b of boundaries) g.setNode(b.id, {});
	for (const b of boundaries) {
		if (
			b.boundaryId &&
			boundaryParent.has(b.boundaryId) &&
			!isCyclicBoundary(b.id, boundaryParent)
		) {
			g.setParent(b.id, b.boundaryId);
		}
	}
	for (const n of nonBoundary) {
		const size = estimateNodeSize(n);
		g.setNode(n.id, { width: size.w, height: size.h });
		if (n.boundaryId && boundaryParent.has(n.boundaryId)) {
			g.setParent(n.id, n.boundaryId);
		}
	}
	const validIds = new Set(nodes.map((n) => n.id));
	for (const e of edges) {
		if (e.source === e.target) continue;
		if (!validIds.has(e.source) || !validIds.has(e.target)) continue;
		g.setEdge(e.source, e.target);
	}

	dagre.layout(g);

	const outNodes: LayoutOutputNode[] = [];
	let emptyBoundaryIndex = 0;
	for (const b of boundaries) {
		const dnode = g.node(b.id) as
			| { x: number; y: number; width?: number; height?: number }
			| undefined;
		const depth = boundaryDepth(b.id, boundaryParent);
		// A boundary with no members (dagre never sized it) — place an empty
		// placeholder box rather than silently dropping it.
		if (!dnode || !dnode.width || !dnode.height) {
			outNodes.push({
				id: b.id,
				type: "custom",
				position: { x: MARGIN_X, y: MARGIN_Y + emptyBoundaryIndex * 20 },
				data: { label: b.label, type: "boundary" },
				zIndex: -100 + depth,
				width: EMPTY_BOUNDARY_SIZE.w,
				height: EMPTY_BOUNDARY_SIZE.h,
			});
			emptyBoundaryIndex++;
			continue;
		}
		outNodes.push({
			id: b.id,
			type: "custom",
			position: { x: dnode.x - dnode.width / 2, y: dnode.y - dnode.height / 2 },
			data: { label: b.label, type: "boundary" },
			// Nesting: an outer boundary must render behind (more negative
			// zIndex than) the inner boundaries it contains, or its dashed
			// border would visually sit on top of them.
			zIndex: -100 + depth,
			width: dnode.width,
			height: dnode.height,
		});
	}
	// Boundaries first (so nested/overlapping boxes are behind regular nodes
	// in DOM order too), outermost first.
	outNodes.sort((a, b) => a.zIndex - b.zIndex);

	for (const n of nonBoundary) {
		const dnode = g.node(n.id) as {
			x: number;
			y: number;
			width: number;
			height: number;
		};
		outNodes.push({
			id: n.id,
			type: "custom",
			position: { x: dnode.x - dnode.width / 2, y: dnode.y - dnode.height / 2 },
			data: buildNodeData(n),
			zIndex: 10,
		});
	}

	// Wire up real React Flow parent-child links for every node dagre placed
	// inside a boundary, converting its absolute position to be relative to
	// that boundary's (still-absolute, looked up here before anything is
	// rewritten) position — done as a final pass over already-absolute
	// coordinates so it doesn't matter what order nodes were pushed in above.
	const absoluteById = new Map(
		outNodes.map((n) => [n.id, { x: n.position.x, y: n.position.y }]),
	);
	const boundaryIdOf = new Map<string, string>();
	for (const b of boundaries) {
		if (
			b.boundaryId &&
			boundaryParent.has(b.boundaryId) &&
			!isCyclicBoundary(b.id, boundaryParent)
		) {
			boundaryIdOf.set(b.id, b.boundaryId);
		}
	}
	for (const n of nonBoundary) {
		if (n.boundaryId && boundaryParent.has(n.boundaryId)) {
			boundaryIdOf.set(n.id, n.boundaryId);
		}
	}
	for (const node of outNodes) {
		const parentId = boundaryIdOf.get(node.id);
		const parentAbs = parentId ? absoluteById.get(parentId) : undefined;
		if (!parentId || !parentAbs) continue;
		node.parentId = parentId;
		node.extent = "parent";
		node.position = {
			x: node.position.x - parentAbs.x,
			y: node.position.y - parentAbs.y,
		};
	}

	// Handle-direction heuristic needs positions in the SAME coordinate space
	// for both ends — `absoluteById` (pre-relative-conversion) rather than the
	// now-parent-relative `outNodes[].position`, since two nodes being
	// compared may not share the same parent (or either may have none).
	const outEdges: LayoutOutputEdge[] = edges.map((e, i) => {
		const src = absoluteById.get(e.source);
		const tgt = absoluteById.get(e.target);
		let sourceHandle = "source-right";
		let targetHandle = "target-left";
		if (src && tgt) {
			const dx = tgt.x - src.x;
			const dy = tgt.y - src.y;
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
				...(e.dataTags !== undefined &&
					e.dataTags.length > 0 && { dataTags: e.dataTags }),
				...(e.dataAssetNames !== undefined &&
					e.dataAssetNames.length > 0 && { dataAssetNames: e.dataAssetNames }),
				...(e.authentication !== undefined && {
					authentication: e.authentication,
				}),
				...(e.authorization !== undefined && {
					authorization: e.authorization,
				}),
			},
		};
	});

	return { nodes: outNodes, edges: outEdges };
}
