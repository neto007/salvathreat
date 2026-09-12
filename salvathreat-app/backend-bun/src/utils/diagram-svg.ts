/**
 * Port of `backend/app/utils/diagram_svg.py`.
 *
 * Server-side SVG renderer for `diagram_data` JSON → inline SVG string,
 * used to embed diagrams in HTML and DOCX reports. Kept as close to the
 * Python source line-for-line as JS allows (same helper names, same branch
 * order) so the generated markup — including the raw floating-point
 * coordinates — matches byte-for-byte with what the Python backend emits
 * for the same `diagram_data` (verified live against
 * `GET /api/products/{id}/download/report`).
 */

interface RawNode {
	id?: string;
	position?: { x?: number; y?: number };
	width?: number | null;
	height?: number | null;
	parentId?: string | null;
	data?: { label?: string; type?: string };
}

interface RawEdge {
	id?: string;
	source?: string;
	target?: string;
	label?: string | null;
	data?: { label?: string };
}

export interface DiagramData {
	nodes?: RawNode[];
	edges?: RawEdge[];
}

interface Node {
	id: string;
	label: string;
	type: string;
	x: number;
	y: number;
	w: number;
	h: number;
	parentId: string | null | undefined;
}

const COLORS: Record<string, string> = {
	process: "#3b82f6",
	datastore: "#10b981",
	external: "#f59e0b",
	boundary: "#6b7280",
};

const NODE_SIZES: Record<string, [number, number]> = {
	process: [96, 96],
	datastore: [140, 40],
	external: [120, 44],
	boundary: [200, 150],
};

const PADDING = 40;

function esc(s: string | null | undefined): string {
	if (!s) return "";
	// Mirrors Python's `html.escape(s, quote=True)`: `&` first, then `<`/`>`,
	// then the two quote characters.
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#x27;");
}

function wrapText(text: string, maxWidth: number, fontSize = 10): string[] {
	const words = text.split(/\s+/).filter((w) => w.length > 0);
	const lines: string[] = [];
	let current = "";
	const charW = fontSize * 0.6;
	for (const word of words) {
		const test = current ? `${current} ${word}` : word;
		if (test.length * charW > maxWidth && current) {
			lines.push(current);
			current = word;
		} else {
			current = test;
		}
	}
	if (current) lines.push(current);
	return lines.length ? lines : [text];
}

function shapeBoundary(
	cx: number,
	cy: number,
	w: number,
	h: number,
	nodeType: string,
	tx: number,
	ty: number,
): [number, number] {
	const dx = tx - cx;
	const dy = ty - cy;
	const length = Math.sqrt(dx * dx + dy * dy) || 1;

	if (nodeType === "process") {
		const r = w / 2;
		return [cx + (dx / length) * r, cy + (dy / length) * r];
	}

	const hw = w / 2;
	const hh = h / 2;
	const absDx = Math.abs(dx);
	const absDy = Math.abs(dy);
	let scale: number;
	if (absDx * hh > absDy * hw) {
		scale = hw / (absDx || 1);
	} else {
		scale = hh / (absDy || 1);
	}
	return [cx + dx * scale, cy + dy * scale];
}

/** Render `diagram_data` to an SVG string. Returns null if there is no data (or no nodes). */
export function renderDiagramSvg(
	diagramData: DiagramData | null | undefined,
): string | null {
	if (!diagramData) return null;

	const nodesRaw = diagramData.nodes ?? [];
	const edgesRaw = diagramData.edges ?? [];
	if (nodesRaw.length === 0) return null;

	// Parse nodes
	const nodes = new Map<string, Node>();
	for (const n of nodesRaw) {
		const nid = n.id ?? "";
		const data = n.data ?? {};
		const pos = n.position ?? {};
		const nodeType = data.type ?? "external";
		const [defaultW, defaultH] = NODE_SIZES[nodeType] ?? NODE_SIZES.external!;
		nodes.set(nid, {
			id: nid,
			label: data.label ?? "",
			type: nodeType,
			x: pos.x ?? 0,
			y: pos.y ?? 0,
			w: n.width || defaultW,
			h: n.height || defaultH,
			parentId: n.parentId,
		});
	}

	// Resolve absolute positions
	const absPos = new Map<string, [number, number]>();

	function resolve(nid: string): [number, number] {
		const cached = absPos.get(nid);
		if (cached) return cached;
		const node = nodes.get(nid);
		if (!node) return [0, 0];
		const pid = node.parentId;
		let result: [number, number];
		if (!pid || !nodes.has(pid)) {
			result = [node.x, node.y];
		} else {
			const [px, py] = resolve(pid);
			result = [px + node.x, py + node.y];
		}
		absPos.set(nid, result);
		return result;
	}

	for (const nid of nodes.keys()) resolve(nid);

	// Bounding box
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const [nid, node] of nodes) {
		const [x, y] = absPos.get(nid)!;
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x + node.w);
		maxY = Math.max(maxY, y + node.h);
	}

	const svgW = maxX - minX + PADDING * 2;
	const svgH = maxY - minY + PADDING * 2;
	const ox = -minX + PADDING;
	const oy = -minY + PADDING;

	const parts: string[] = [];
	parts.push(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" style="background:#ffffff;border-radius:8px;">`,
	);
	parts.push(
		'<defs><marker id="ah" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0,10 3.5,0 7" fill="#444"/></marker></defs>',
	);

	// Boundaries
	for (const [nid, node] of nodes) {
		if (node.type !== "boundary") continue;
		const [x, y] = absPos.get(nid)!;
		parts.push(
			`<rect x="${x + ox}" y="${y + oy}" width="${node.w}" height="${node.h}" fill="none" stroke="${COLORS.boundary}" stroke-width="1.5" stroke-dasharray="6 4" rx="4"/>`,
		);
		parts.push(
			`<text x="${x + ox + 8}" y="${y + oy + 16}" font-size="10" fill="${COLORS.boundary}" font-family="sans-serif">${esc(node.label || "Trust Boundary")}</text>`,
		);
	}

	// Edges — TD style: straight parallel lines with labels spaced along the path
	const edgeGroups = new Map<string, RawEdge[]>();
	for (const e of edgesRaw) {
		const key = [e.source ?? "", e.target ?? ""].sort().join("|");
		const group = edgeGroups.get(key) ?? [];
		group.push(e);
		edgeGroups.set(key, group);
	}

	for (const group of edgeGroups.values()) {
		for (let i = 0; i < group.length; i++) {
			const e = group[i]!;
			const srcId = e.source ?? "";
			const tgtId = e.target ?? "";
			const src = nodes.get(srcId);
			const tgt = nodes.get(tgtId);
			if (!src || !tgt) continue;

			const [sx, sy] = absPos.get(srcId)!;
			const [tx, ty] = absPos.get(tgtId)!;
			const scx = sx + ox + src.w / 2;
			const scy = sy + oy + src.h / 2;
			const tcx = tx + ox + tgt.w / 2;
			const tcy = ty + oy + tgt.h / 2;

			const start = shapeBoundary(scx, scy, src.w, src.h, src.type, tcx, tcy);
			const end = shapeBoundary(tcx, tcy, tgt.w, tgt.h, tgt.type, scx, scy);

			// For parallel edges: offset the entire line perpendicular to the path
			const dx = end[0] - start[0];
			const dy = end[1] - start[1];
			const length = Math.sqrt(dx * dx + dy * dy) || 1;
			const perpX = -dy / length;
			const perpY = dx / length;

			// Offset each parallel edge by 16px perpendicular (enough for labels)
			const midCount = (group.length - 1) / 2;
			const lineOffset = (i - midCount) * 16;

			const x1 = start[0] + perpX * lineOffset;
			const y1 = start[1] + perpY * lineOffset;
			const x2 = end[0] + perpX * lineOffset;
			const y2 = end[1] + perpY * lineOffset;

			// Draw the edge line
			parts.push(
				`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#888" stroke-width="1" stroke-dasharray="4 3" marker-end="url(#ah)"/>`,
			);

			// Label: place above the edge line, near the source-side quarter
			const label = e.label || e.data?.label || "";
			if (label) {
				// Position at 30% along the line from source
				const t = 0.3;
				const lx = x1 + (x2 - x1) * t;
				const ly = y1 + (y2 - y1) * t - 10; // 10px above the line
				const trunc = label.length > 28 ? `${label.slice(0, 28)}...` : label;
				parts.push(
					`<text x="${lx}" y="${ly}" font-size="9" fill="#333" font-family="sans-serif">${esc(trunc)}</text>`,
				);
			}
		}
	}

	// Nodes (non-boundary)
	for (const [nid, node] of nodes) {
		if (node.type === "boundary") continue;
		const [x, y] = absPos.get(nid)!;
		const px = x + ox;
		const py = y + oy;
		const { w, h } = node;
		const color = COLORS[node.type] ?? COLORS.external;

		if (node.type === "process") {
			const cx = px + w / 2;
			const cy = py + h / 2;
			const r = w / 2;
			parts.push(
				`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="2"/>`,
			);
			const lines = wrapText(node.label, r * 1.4, 10);
			const startY = cy - (lines.length - 1) * 6;
			for (let j = 0; j < Math.min(lines.length, 3); j++) {
				parts.push(
					`<text x="${cx}" y="${startY + j * 12}" font-size="10" fill="#222" font-family="sans-serif" text-anchor="middle" dominant-baseline="middle">${esc(lines[j])}</text>`,
				);
			}
		} else if (node.type === "datastore") {
			parts.push(
				`<line x1="${px}" y1="${py}" x2="${px + w}" y2="${py}" stroke="${color}" stroke-width="2"/>`,
			);
			parts.push(
				`<line x1="${px}" y1="${py + h}" x2="${px + w}" y2="${py + h}" stroke="${color}" stroke-width="2"/>`,
			);
			const lines = wrapText(node.label, w - 10, 10);
			const cy = py + h / 2;
			const startY = cy - (lines.length - 1) * 6;
			for (let j = 0; j < Math.min(lines.length, 2); j++) {
				parts.push(
					`<text x="${px + w / 2}" y="${startY + j * 12}" font-size="10" fill="#222" font-family="sans-serif" text-anchor="middle" dominant-baseline="middle">${esc(lines[j])}</text>`,
				);
			}
		} else {
			parts.push(
				`<rect x="${px}" y="${py}" width="${w}" height="${h}" fill="none" stroke="${color}" stroke-width="2" rx="3"/>`,
			);
			const lines = wrapText(node.label, w - 10, 10);
			const cy = py + h / 2;
			const startY = cy - (lines.length - 1) * 6;
			for (let j = 0; j < Math.min(lines.length, 2); j++) {
				parts.push(
					`<text x="${px + w / 2}" y="${startY + j * 12}" font-size="10" fill="#222" font-family="sans-serif" text-anchor="middle" dominant-baseline="middle">${esc(lines[j])}</text>`,
				);
			}
		}
	}

	parts.push("</svg>");
	return parts.join("\n");
}
