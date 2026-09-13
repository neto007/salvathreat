/**
 * Port of the 16 tools in `backend/app/ai/agent.py`. Each tool mutates the
 * shared `AgentDeps`-equivalent context (`ToolDeps.proposals`) exactly like
 * the Python `ctx.deps` — proposals are held in memory for the duration of
 * one chat turn and only written to the database when the user approves
 * them (see `services/ai-service.ts::approveProposal`).
 *
 * Parameter schemas use TypeBox (`Type.Object`), not Zod — this is what
 * `@earendil-works/pi-ai`'s `Tool.parameters` type requires (`TSchema` from
 * the `typebox` package), independent of the Zod validation used everywhere
 * else in this backend for HTTP request bodies.
 */

import type { Static } from "typebox";
import { Type } from "typebox";
import { prisma } from "../database";
import { calculateRisk } from "../services/risk";
import { buildNodeData, computeAutoLayout } from "./diagram-layout";

export interface Proposal {
	id: string;
	type: string;
	element_id: string;
	element_type: string;
	element_label?: string;
	threat_id?: number;
	mitigation_id?: number;
	name?: string;
	description?: string;
	category?: string | null;
	model_id?: number | null;
	framework_id?: number | null;
	framework_name?: string;
	pending_model_proposal_id?: string | null;
	reasoning?: string;
	confidence?: string;
	likelihood?: number | null;
	impact?: number | null;
	risk_score?: number | null;
	severity?: string | null;
	/** Short justification for the likelihood/impact score, saved into `diagram_threats.comments` on approval — set only when the score isn't self-evident from `reasoning` alone (e.g. a borderline call, or a factor a reviewer might not otherwise notice). */
	risk_comment?: string | null;
	for_threat_proposal_id?: string | null;
	linked_threat_kb_id?: number | null;
	diagram_threat_id?: number;
	diagram_item_id?: number;
	/** For a `create_linked_diagram` proposal: the id of the diagram this content is written to, when that diagram ALREADY exists (this element was already linked, so it's an update, not a new drill-down diagram) — absent means approval creates a brand-new `diagrams` row (named from `name`) first, then links `element_id` (in the diagram this conversation is scoped to) to it. */
	target_diagram_id?: number;
	/** Full ReactFlow-shaped BRAND NEW nodes/edges from `computeAutoLayout`, ready to append to `diagram_data` verbatim on approval. */
	diagram_nodes?: import("./diagram-layout").LayoutOutputNode[];
	diagram_edges?: import("./diagram-layout").LayoutOutputEdge[];
	/** Field patches for nodes that already exist in the diagram (matched by real id) — reconciliation updates an existing node's `data` in place instead of duplicating it. Position/size are left untouched unless `width`/`height` (growing an existing boundary to fit new/moved members) or `x`/`y` (moving an existing element into a different existing boundary — always relative to `parentId`'s position, React Flow's own contract for a parented node, never an absolute canvas coordinate) are given. `parentId` sets the real React Flow parent-child link when a move targets a boundary, so dragging that boundary afterward actually carries this node along. */
	diagram_node_updates?: {
		id: string;
		data: Record<string, unknown>;
		width?: number;
		height?: number;
		x?: number;
		y?: number;
		parentId?: string;
	}[];
	/** Field patches for edges that already exist in the diagram (matched by `source`+`target` pair) — same reconciliation idea as `diagram_node_updates`. */
	diagram_edge_updates?: {
		source: string;
		target: string;
		label?: string;
		data: Record<string, unknown>;
	}[];
	/** Real existing node ids (see `propose_diagram_removal`) to delete on approval, along with any edge touching them. */
	diagram_node_removals?: string[];
	status: "pending" | "approved" | "dismissed";
}

export interface ToolDeps {
	diagramId: number;
	conversationId: number;
	modelId: number | null;
	frameworkId: number | null;
	proposals: Proposal[];
	pendingModelProposalId: string | null;
	emit: (message: string) => void;
}

function shortId(prefix: string): string {
	return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

interface DiagramNode {
	id?: string;
	data?: {
		label?: string;
		type?: string;
		internetFacing?: boolean;
		encryptedAtRest?: boolean;
		technology?: string;
		linkedDiagramId?: number;
	};
	position?: { x?: number; y?: number };
	width?: number;
	height?: number;
}
interface DiagramEdge {
	id?: string;
	source?: string;
	target?: string;
	label?: string;
	data?: {
		label?: string;
		protocol?: string;
		encrypted?: boolean;
		dataTags?: string[];
		authentication?: string;
		authorization?: string;
		/** Ids into the `data_assets` catalog — see `routers/data-assets.ts`. Manually curated by users in the inspector panel, not set by the AI. */
		dataAssetIds?: number[];
	};
}
interface DiagramData {
	nodes?: DiagramNode[];
	edges?: DiagramEdge[];
}

// Default center-point sizing when a node doesn't carry explicit width/height
// (fixed-size process/datastore/external nodes rarely do) — mirrors the sizes
// in `diagram-layout.ts` / `ImportDrawioButton.tsx`'s FIXED constant. Only
// used to approximate a node's center for boundary-containment checks below.
const DEFAULT_NODE_SIZE = { w: 100, h: 60 };

/**
 * For each boundary node, which non-boundary node ids fall inside its
 * geometric bounding box (center-point test, mirrors the frontend's
 * `getBoundaryUnder` used for visual nesting on drag). A node can be
 * "inside" multiple overlapping boundaries; the first match wins here,
 * which is fine for the coarse "does this flow cross a boundary" signal.
 */
function computeBoundaryMembership(nodes: DiagramNode[]): Map<string, string> {
	const boundaries = nodes.filter((n) => n.data?.type === "boundary" && n.id);
	const membership = new Map<string, string>();
	if (boundaries.length === 0) return membership;

	for (const node of nodes) {
		if (!node.id || node.data?.type === "boundary") continue;
		const size = {
			w: node.width ?? DEFAULT_NODE_SIZE.w,
			h: node.height ?? DEFAULT_NODE_SIZE.h,
		};
		const cx = (node.position?.x ?? 0) + size.w / 2;
		const cy = (node.position?.y ?? 0) + size.h / 2;
		for (const boundary of boundaries) {
			const bx = boundary.position?.x ?? 0;
			const by = boundary.position?.y ?? 0;
			const bw = boundary.width ?? 0;
			const bh = boundary.height ?? 0;
			if (cx >= bx && cx <= bx + bw && cy >= by && cy <= by + bh) {
				membership.set(
					node.id,
					boundary.data?.label ?? boundary.id ?? "Boundary",
				);
				break;
			}
		}
	}
	return membership;
}

async function getElementLabel(
	deps: ToolDeps,
	elementId: string,
): Promise<string> {
	const diagram = await prisma.diagrams.findUnique({
		where: { id: deps.diagramId },
	});
	const data = (diagram?.diagram_data ?? {}) as DiagramData;
	for (const node of data.nodes ?? []) {
		if (node.id === elementId) return node.data?.label || elementId;
	}
	for (const edge of data.edges ?? []) {
		if (edge.id === elementId) {
			const label = edge.data?.label || edge.label;
			if (label) return label;
			const nodeMap = new Map(
				(data.nodes ?? []).map((n) => [n.id, n.data?.label || n.id]),
			);
			return `${nodeMap.get(edge.source) ?? edge.source} → ${nodeMap.get(edge.target) ?? edge.target}`;
		}
	}
	return elementId;
}

function severityForRiskScore(score: number): string {
	if (score <= 5) return "low";
	if (score <= 12) return "medium";
	if (score <= 19) return "high";
	return "critical";
}

// ── Tool 1: get_diagram_context ──────────────────────────────────────────

export async function getDiagramContext(
	deps: ToolDeps,
	targetDiagramId?: number,
) {
	deps.emit("Reading diagram structure…");
	const diagram = await prisma.diagrams.findUnique({
		where: { id: targetDiagramId ?? deps.diagramId },
	});
	if (!diagram) return { error: "Diagram not found" };

	const data = (diagram.diagram_data ?? {}) as DiagramData;
	const nodes = data.nodes ?? [];
	const edges = data.edges ?? [];
	const nodeLabels = new Map(
		nodes.map((n) => [n.id ?? "", n.data?.label ?? n.id ?? ""]),
	);

	const nonBoundaryNodes = nodes.filter((n) => n.data?.type !== "boundary");

	// An element's `technology` (e.g. "aws-s3") may match a Component Library
	// template's `slug` — those templates carry manually-curated
	// threats/mitigations specific to that exact service, which are more
	// precise than a generic STRIDE/OWASP knowledge-base search. Batch-fetch
	// every candidate once rather than a query per element. Matching isn't
	// exact-only: the AI emits short-form slugs (e.g. "aws-sqs") that don't
	// always equal the library's slug (e.g. "aws-sqs-sns"), so exact match is
	// tried first and a same-provider prefix match ("aws-sqs" vs
	// "aws-sqs-sns") is the fallback — same spirit as the frontend's
	// `resolveCloudIconSlug`, but not shared code since this runs server-side
	// against the DB instead of the bundled icon slug list.
	const technologies = [
		...new Set(
			nonBoundaryNodes
				.map((n) => n.data?.technology?.trim().toLowerCase())
				.filter((t): t is string => !!t),
		),
	];
	// Scoped to the ACTIVE framework: a curated template (e.g. "aws-aurora")
	// is cross-referenced against every framework's KB (STRIDE, OWASP, LINDDUN,
	// PASTA, MITRE ATT&CK, ...), often 20-30+ entries combined. STEP 1 in the
	// system prompt mandates proposing every one of `component_threats` — with
	// no filter here, that dumped threats from OTHER frameworks into whatever
	// single-framework model is active (a real, observed case: an OWASP Mobile
	// Top 10 entry saved into a STRIDE model), and inflated a single element to
	// 30+ proposals, which was enough on its own to push a whole diagram's
	// analysis request past a local model's context window. `deps.frameworkId`
	// is unset only before STEP -1 resolves a framework; don't filter to
	// nothing in that unlikely case.
	const allComponentTemplates = technologies.length
		? await prisma.component_templates.findMany({
				include: {
					component_template_threats: {
						...(deps.frameworkId != null
							? { where: { threats: { framework_id: deps.frameworkId } } }
							: {}),
						include: { threats: true },
					},
					component_template_mitigations: {
						...(deps.frameworkId != null
							? { where: { mitigations: { framework_id: deps.frameworkId } } }
							: {}),
						include: { mitigations: true },
					},
				},
			})
		: [];
	const componentBySlug = new Map(
		allComponentTemplates.map((c) => [c.slug, c]),
	);

	function resolveComponent(technology: string) {
		const exact = componentBySlug.get(technology);
		if (exact) return exact;
		return (
			allComponentTemplates.find(
				(c) => c.slug.startsWith(technology) || technology.startsWith(c.slug),
			) ?? null
		);
	}

	// A node can point at another diagram (`linkedDiagramId`) that already has
	// its own detailed threat model elsewhere — e.g. a whole sub-system
	// collapsed into one node on a higher-level architecture diagram. Batch-
	// fetch a name + threat-count + worst-severity summary for every linked
	// diagram referenced, same batching approach as the component-template
	// lookup above.
	const linkedDiagramIds = [
		...new Set(
			nonBoundaryNodes
				.map((n) => n.data?.linkedDiagramId)
				.filter((id): id is number => typeof id === "number"),
		),
	];
	const [linkedDiagrams, linkedThreats] = linkedDiagramIds.length
		? await Promise.all([
				prisma.diagrams.findMany({
					where: { id: { in: linkedDiagramIds } },
					select: { id: true, name: true },
				}),
				prisma.diagram_threats.findMany({
					where: { diagram_id: { in: linkedDiagramIds } },
					select: { diagram_id: true, severity: true },
				}),
			])
		: [[], []];
	const SEVERITY_RANK = ["low", "medium", "high", "critical"];
	const linkedSummaryById = new Map(
		linkedDiagrams.map((d) => {
			const threats = linkedThreats.filter((t) => t.diagram_id === d.id);
			const highestSeverity = threats.reduce<string | null>((worst, t) => {
				if (!t.severity) return worst;
				if (
					!worst ||
					SEVERITY_RANK.indexOf(t.severity) > SEVERITY_RANK.indexOf(worst)
				) {
					return t.severity;
				}
				return worst;
			}, null);
			return [
				d.id,
				{
					name: d.name,
					threat_count: threats.length,
					highest_severity: highestSeverity,
				},
			];
		}),
	);

	const elements = nonBoundaryNodes.map((n) => {
		const technology = n.data?.technology?.trim().toLowerCase();
		const component = technology ? resolveComponent(technology) : null;
		const linkedDiagram =
			typeof n.data?.linkedDiagramId === "number"
				? (linkedSummaryById.get(n.data.linkedDiagramId) ?? null)
				: null;
		return {
			id: n.id,
			label: n.data?.label ?? "Unnamed",
			type: n.data?.type ?? "unknown",
			// Independent of boundary membership — a managed service outside every
			// boundary is NOT automatically "exposed"; this is the actual signal
			// for that. `null` means genuinely unknown, not "assume private".
			internet_facing: n.data?.internetFacing ?? null,
			// Only meaningful for `datastore` elements; `null` for everything else
			// (and for datastores where the input gave no signal either way).
			encrypted_at_rest: n.data?.encryptedAtRest ?? null,
			// Curated threats/mitigations from a matching Component Library
			// template (by `technology` == template slug) — prefer these over a
			// generic KB search for this element when present; they were
			// hand-picked for this exact technology, not just its element type.
			component_template: component ? component.name : null,
			// `category` is what lets the model judge whether a curated item
			// actually applies to THIS element's real data flows (see the
			// system prompt's STEP 1 relevance check) instead of proposing
			// every entry in the technology's canned set unconditionally —
			// e.g. an "Injection" or "SQL Injection"-named entry only makes
			// sense when some flow touching this element plausibly reads/
			// writes a data store; without the category, the model only has
			// an English name string to go on, which is a much weaker signal.
			component_threats: component
				? component.component_template_threats.map((ct) => ({
						id: ct.threats.id,
						name: ct.threats.name,
						category: ct.threats.category,
					}))
				: [],
			component_mitigations: component
				? component.component_template_mitigations.map((cm) => ({
						id: cm.mitigations.id,
						name: cm.mitigations.name,
						category: cm.mitigations.category,
					}))
				: [],
			// Non-null means this element is a collapsed reference to another
			// diagram that already has its own detailed threat model — see the
			// mandatory check in the system prompt's STEP 1 for how this changes
			// what gets proposed for this specific element.
			linked_diagram: linkedDiagram,
		};
	});
	// `id` is included (not just the label) so a diagram-update workflow can
	// reference an EXISTING boundary by its real id when placing new elements
	// inside it — see `propose_diagram_creation`'s `boundary_id` reconciliation.
	const boundaries = nodes
		.filter((n) => n.data?.type === "boundary")
		.map((n) => ({ id: n.id ?? "", label: n.data?.label ?? "Boundary" }));
	const boundaryMembership = computeBoundaryMembership(nodes);

	// Data assets are a manually-curated catalog (see routers/data-assets.ts) —
	// a flow's `dataAssetIds` links it to one or more named, centrally-classified
	// data types. Fetch them once and merge each asset's own `tags` into that
	// flow's `data_tags`, so a flow tagged only via the catalog still drives
	// analysis the same way an ad-hoc `data_tags` value would.
	const assetIds = [
		...new Set(edges.flatMap((e) => e.data?.dataAssetIds ?? [])),
	];
	const assetRows = assetIds.length
		? await prisma.data_assets.findMany({ where: { id: { in: assetIds } } })
		: [];
	const assetById = new Map(assetRows.map((a) => [a.id, a]));

	const flows = edges.map((e) => {
		const fromBoundary = boundaryMembership.get(e.source ?? "");
		const toBoundary = boundaryMembership.get(e.target ?? "");
		const linkedAssets = (e.data?.dataAssetIds ?? [])
			.map((id) => assetById.get(id))
			.filter((a): a is NonNullable<typeof a> => !!a);
		const assetTags = linkedAssets.flatMap((a) =>
			Array.isArray(a.tags) ? (a.tags as string[]) : [],
		);
		const dataTags = [...new Set([...(e.data?.dataTags ?? []), ...assetTags])];
		return {
			id: e.id,
			from: e.source ?? "",
			from_label: nodeLabels.get(e.source ?? "") ?? e.source ?? "",
			to: e.target ?? "",
			to_label: nodeLabels.get(e.target ?? "") ?? e.target ?? "",
			label: e.data?.label || e.label || "Data Flow",
			protocol: e.data?.protocol ?? null,
			encrypted: e.data?.encrypted ?? null,
			data_tags: dataTags,
			// Named catalog assets this flow carries, when curated — e.g.
			// ["Credit card number"]. Cite these by name in reasoning when
			// present; they're a stronger signal than a bare data_tags value
			// since a human explicitly classified this exact data type.
			data_assets: linkedAssets.map((a) => a.name),
			authentication: e.data?.authentication ?? null,
			authorization: e.data?.authorization ?? null,
			// Computed geometrically (node positions vs. boundary bounding boxes) —
			// not an LLM guess. `false` means both ends share the same boundary (or
			// neither is in one); `true` means the flow crosses a real boundary edge.
			crosses_boundary: fromBoundary !== toBoundary,
			from_boundary: fromBoundary ?? null,
			to_boundary: toBoundary ?? null,
		};
	});

	return {
		diagram_name: diagram.name,
		elements,
		trust_boundaries: boundaries,
		data_flows: flows,
	};
}

// ── Tool 1b: get_linked_diagram_context ──────────────────────────────────

const GetLinkedDiagramContextParams = Type.Object({
	element_id: Type.String({
		description:
			"Real id (from get_diagram_context's `elements[].id`) of an element on THIS diagram that already has a linked drill-down diagram (its `linked_diagram` field is non-null).",
	}),
});

/**
 * Same shape as `get_diagram_context`, but for the diagram linked to one
 * element on the CURRENT diagram — needed before calling
 * `propose_create_linked_diagram` to UPDATE an already-linked diagram (not
 * create a new one): without seeing its real element ids first, the agent
 * can't reuse them for reconciliation and would end up duplicating content
 * instead of updating it, the same failure mode `propose_diagram_creation`
 * avoids by mandating `get_diagram_context` first.
 */
export async function getLinkedDiagramContext(
	deps: ToolDeps,
	args: Static<typeof GetLinkedDiagramContextParams>,
) {
	const diagram = await prisma.diagrams.findUnique({
		where: { id: deps.diagramId },
	});
	const data = (diagram?.diagram_data ?? {}) as DiagramData;
	const node = (data.nodes ?? []).find((n) => n.id === args.element_id);
	if (!node) {
		return {
			error: `'${args.element_id}' is not a real element id on this diagram. Use the exact id from get_diagram_context's elements[].id.`,
		};
	}
	const linkedId = node.data?.linkedDiagramId as number | undefined;
	if (!linkedId) {
		return {
			error: `'${args.element_id}' has no linked diagram yet — nothing to inspect. Call propose_create_linked_diagram to create one.`,
		};
	}
	return getDiagramContext(deps, linkedId);
}

// ── Tool 2: get_existing_diagram_analysis ────────────────────────────────

export async function getExistingDiagramAnalysis(deps: ToolDeps) {
	deps.emit("Checking existing analysis…");
	const [existingThreats, existingMits, prevMsgs, diagram] = await Promise.all([
		prisma.diagram_threats.findMany({ where: { diagram_id: deps.diagramId } }),
		prisma.diagram_mitigations.findMany({
			where: { diagram_id: deps.diagramId },
		}),
		prisma.ai_messages.findMany({
			where: { conversation_id: deps.conversationId, role: "assistant" },
		}),
		prisma.diagrams.findUnique({ where: { id: deps.diagramId } }),
	]);

	const prevThreatKeys = new Set<string>();
	const prevMitKeys = new Set<string>();
	for (const msg of prevMsgs) {
		for (const p of (msg.proposals ?? []) as unknown as Proposal[]) {
			if (p.status === "pending" || p.status === "approved") {
				if (p.type === "threat")
					prevThreatKeys.add(`${p.element_id}:${p.threat_id}`);
				else prevMitKeys.add(`${p.element_id}:${p.mitigation_id}`);
			}
		}
	}

	const threatIds = [...new Set(existingThreats.map((t) => t.threat_id))];
	const mitIds = [...new Set(existingMits.map((m) => m.mitigation_id))];
	const [threatRows, mitRows] = await Promise.all([
		threatIds.length
			? prisma.threats.findMany({ where: { id: { in: threatIds } } })
			: [],
		mitIds.length
			? prisma.mitigations.findMany({ where: { id: { in: mitIds } } })
			: [],
	]);
	const threatMap = new Map(threatRows.map((t) => [t.id, t]));
	const mitMap = new Map(mitRows.map((m) => [m.id, m]));

	const elementLabelMap = new Map<string, string>();
	const data = (diagram?.diagram_data ?? {}) as DiagramData;
	for (const n of data.nodes ?? [])
		if (n.id) elementLabelMap.set(n.id, n.data?.label || n.id);
	for (const e of data.edges ?? [])
		if (e.id) elementLabelMap.set(e.id, e.data?.label || e.label || e.id);

	const threatsByElement: Record<string, Record<string, unknown>[]> = {};
	for (const dt of existingThreats) {
		const t = threatMap.get(dt.threat_id);
		const entry: Record<string, unknown> = {
			diagram_threat_id: dt.id,
			threat_id: dt.threat_id,
			name: t ? t.name : `Threat #${dt.threat_id}`,
			element: elementLabelMap.get(dt.element_id) ?? dt.element_id,
			status: dt.status,
		};
		if (dt.likelihood !== null) {
			entry.likelihood = dt.likelihood;
			entry.impact = dt.impact;
			entry.severity = dt.severity;
		}
		threatsByElement[dt.element_id] ??= [];
		threatsByElement[dt.element_id]!.push(entry);
	}

	const mitsByElement: Record<string, Record<string, unknown>[]> = {};
	for (const dm of existingMits) {
		const m = mitMap.get(dm.mitigation_id);
		mitsByElement[dm.element_id] ??= [];
		mitsByElement[dm.element_id]!.push({
			diagram_mitigation_id: dm.id,
			mitigation_id: dm.mitigation_id,
			name: m ? m.name : `Mitigation #${dm.mitigation_id}`,
			status: dm.status,
		});
	}

	return {
		existing_threats: threatsByElement,
		existing_mitigations: mitsByElement,
		pending_proposals: {
			threats: [...prevThreatKeys].map((k) => k.split(":")),
			mitigations: [...prevMitKeys].map((k) => k.split(":")),
		},
	};
}

// ── Tools 3-4: KB threats / mitigations (no Redis cache port — see finding) ─

export async function getKnowledgeBaseThreats(deps: ToolDeps) {
	deps.emit("Loading threat knowledge base…");
	const threats = await prisma.threats.findMany({
		where: {
			is_custom: false,
			...(deps.frameworkId ? { framework_id: deps.frameworkId } : {}),
		},
	});
	return threats.map((t) => ({ id: t.id, name: t.name, category: t.category }));
}

export async function getKnowledgeBaseMitigations(deps: ToolDeps) {
	deps.emit("Loading mitigation knowledge base…");
	const mits = await prisma.mitigations.findMany({
		where: {
			is_custom: false,
			...(deps.frameworkId ? { framework_id: deps.frameworkId } : {}),
		},
	});
	return mits.map((m) => ({ id: m.id, name: m.name, category: m.category }));
}

// ── Tool 5: propose_threat ────────────────────────────────────────────────

const ProposeThreatParams = Type.Object({
	element_id: Type.String(),
	element_type: Type.String(),
	threat_id: Type.Integer(),
	reasoning: Type.String(),
	confidence: Type.Optional(Type.String({ default: "medium" })),
	model_proposal_id: Type.Optional(Type.String({ default: "" })),
	likelihood: Type.Optional(
		Type.Union([Type.Integer(), Type.Null()], {
			description:
				"How likely this specific threat is to be exploited on THIS element/flow, 1 (rare) to 5 (near-certain) — judge from the diagram's actual signals (internet-facing?, authentication/authorization present?, encryption in transit/at rest?). Set this for every threat during regular analysis — omit only when genuinely unjudgeable.",
		}),
	),
	impact: Type.Optional(
		Type.Union([Type.Integer(), Type.Null()], {
			description:
				"How severe the consequence would be if exploited, 1 (negligible) to 5 (catastrophic) — judge from what's actually at stake (data sensitivity, blast radius). Set this for every threat during regular analysis — omit only when genuinely unjudgeable.",
		}),
	),
	risk_comment: Type.Optional(
		Type.String({
			description:
				"A short (1-2 sentence) justification for the score, ONLY when it isn't already obvious from `reasoning`. Omit when self-evident.",
		}),
	),
	translated_name: Type.Optional(
		Type.String({
			description:
				"This KB threat's `name`, translated into the language you're responding in (per the 'Response language' instruction). Required whenever you're responding in a non-English language — the catalog itself is English-only, and showing an English name next to Portuguese (or other-language) reasoning looks broken. Omit when responding in English.",
		}),
	),
	translated_description: Type.Optional(
		Type.String({
			description:
				"This KB threat's `description`, translated the same way as `translated_name`. Omit when responding in English.",
		}),
	),
});

export async function proposeThreat(
	deps: ToolDeps,
	args: Static<typeof ProposeThreatParams>,
): Promise<string> {
	const { element_id, element_type, threat_id, reasoning } = args;
	const confidence = args.confidence ?? "medium";
	const modelProposalId = args.model_proposal_id ?? "";
	const likelihood = args.likelihood ?? null;
	const impact = args.impact ?? null;

	const alreadyInDiagram = await prisma.diagram_threats.findFirst({
		where: { diagram_id: deps.diagramId, element_id, threat_id },
	});
	if (alreadyInDiagram)
		return `Skipped — threat #${threat_id} already exists on ${element_id}`;

	const priorMsgs = await prisma.ai_messages.findMany({
		where: { conversation_id: deps.conversationId },
	});
	for (const msg of priorMsgs) {
		for (const p of (msg.proposals ?? []) as unknown as Proposal[]) {
			if (
				p.type === "threat" &&
				p.element_id === element_id &&
				p.threat_id === threat_id &&
				(p.status === "pending" || p.status === "approved")
			) {
				return `Skipped — threat #${threat_id} already proposed for ${element_id}`;
			}
		}
	}
	if (
		deps.proposals.some(
			(p) =>
				p.type === "threat" &&
				p.element_id === element_id &&
				p.threat_id === threat_id,
		)
	) {
		return `Skipped — threat #${threat_id} already proposed in this response`;
	}

	deps.emit(
		`Proposing threat #${threat_id} on ${element_type} '${element_id}'…`,
	);
	const riskScore = likelihood && impact ? likelihood * impact : null;
	const severity = riskScore !== null ? severityForRiskScore(riskScore) : null;

	const proposalId = shortId("prop_t");
	const threat = await prisma.threats.findUnique({ where: { id: threat_id } });
	// Belt-and-suspenders against the framework-mismatch the system prompt
	// calls its "most important rule" — enforced here, not just requested,
	// because a curated Component Library id (see get_diagram_context) can
	// legitimately belong to any framework, and nothing stops the model from
	// citing one that doesn't match the model it's currently writing to.
	if (
		deps.frameworkId != null &&
		threat &&
		threat.framework_id !== deps.frameworkId
	) {
		return `Skipped — threat #${threat_id} ('${threat.name}') belongs to a different framework than the active model (framework_id=${deps.frameworkId}). Use get_knowledge_base_threats to find an id from the active framework instead.`;
	}
	deps.proposals.push({
		id: proposalId,
		type: "threat",
		element_id,
		element_type,
		element_label: await getElementLabel(deps, element_id),
		threat_id,
		name:
			args.translated_name || (threat ? threat.name : `Threat #${threat_id}`),
		description: args.translated_description ?? threat?.description ?? "",
		category: threat?.category ?? null,
		model_id: deps.modelId,
		pending_model_proposal_id: modelProposalId || deps.pendingModelProposalId,
		reasoning,
		confidence: ["low", "medium", "high"].includes(confidence)
			? confidence
			: "medium",
		likelihood,
		impact,
		risk_score: riskScore,
		severity,
		risk_comment: args.risk_comment ?? null,
		status: "pending",
	});
	return `Threat proposal '${threat ? threat.name : threat_id}' registered as ${proposalId}`;
}

// ── Tool 6: propose_mitigation ────────────────────────────────────────────

const ProposeMitigationParams = Type.Object({
	element_id: Type.String(),
	element_type: Type.String(),
	mitigation_id: Type.Integer(),
	reasoning: Type.String(),
	confidence: Type.Optional(Type.String({ default: "medium" })),
	for_threat_proposal_id: Type.Optional(Type.String({ default: "" })),
	model_proposal_id: Type.Optional(Type.String({ default: "" })),
	translated_name: Type.Optional(
		Type.String({
			description:
				"This KB mitigation's `name`, translated into the language you're responding in. Required whenever you're responding in a non-English language. Omit when responding in English.",
		}),
	),
	translated_description: Type.Optional(
		Type.String({
			description:
				"This KB mitigation's `description`, translated the same way as `translated_name`. Omit when responding in English.",
		}),
	),
});

export async function proposeMitigation(
	deps: ToolDeps,
	args: Static<typeof ProposeMitigationParams>,
): Promise<string> {
	const { element_id, element_type, mitigation_id, reasoning } = args;
	const confidence = args.confidence ?? "medium";
	const forThreatProposalId = args.for_threat_proposal_id ?? "";
	const modelProposalId = args.model_proposal_id ?? "";

	const alreadyInDiagram = await prisma.diagram_mitigations.findFirst({
		where: { diagram_id: deps.diagramId, element_id, mitigation_id },
	});
	if (alreadyInDiagram)
		return `Skipped — mitigation #${mitigation_id} already exists on ${element_id}`;

	const priorMsgs = await prisma.ai_messages.findMany({
		where: { conversation_id: deps.conversationId },
	});
	for (const msg of priorMsgs) {
		for (const p of (msg.proposals ?? []) as unknown as Proposal[]) {
			if (
				p.type === "mitigation" &&
				p.element_id === element_id &&
				p.mitigation_id === mitigation_id &&
				(p.status === "pending" || p.status === "approved")
			) {
				return `Skipped — mitigation #${mitigation_id} already proposed for ${element_id}`;
			}
		}
	}
	if (
		deps.proposals.some(
			(p) =>
				p.type === "mitigation" &&
				p.element_id === element_id &&
				p.mitigation_id === mitigation_id,
		)
	) {
		return `Skipped — mitigation #${mitigation_id} already proposed in this response`;
	}

	deps.emit(`Proposing mitigation #${mitigation_id} on '${element_id}'…`);
	const proposalId = shortId("prop_m");
	const mit = await prisma.mitigations.findUnique({
		where: { id: mitigation_id },
	});
	if (
		deps.frameworkId != null &&
		mit &&
		mit.framework_id !== deps.frameworkId
	) {
		return `Skipped — mitigation #${mitigation_id} ('${mit.name}') belongs to a different framework than the active model (framework_id=${deps.frameworkId}). Use get_knowledge_base_mitigations to find an id from the active framework instead.`;
	}

	let linkedThreatKbId: number | undefined;
	if (forThreatProposalId) {
		const linked = deps.proposals.find(
			(p) => p.id === forThreatProposalId && p.type === "threat",
		);
		linkedThreatKbId = linked?.threat_id;
	}

	deps.proposals.push({
		id: proposalId,
		type: "mitigation",
		element_id,
		element_type,
		element_label: await getElementLabel(deps, element_id),
		mitigation_id,
		name:
			args.translated_name || (mit ? mit.name : `Mitigation #${mitigation_id}`),
		description: args.translated_description ?? mit?.description ?? "",
		category: mit?.category ?? null,
		model_id: deps.modelId,
		pending_model_proposal_id: modelProposalId || deps.pendingModelProposalId,
		reasoning,
		confidence: ["low", "medium", "high"].includes(confidence)
			? confidence
			: "medium",
		for_threat_proposal_id: forThreatProposalId || null,
		linked_threat_kb_id: linkedThreatKbId ?? null,
		status: "pending",
	});
	return `Mitigation proposal '${mit ? mit.name : mitigation_id}' registered as ${proposalId}`;
}

// ── Tool 7: get_available_frameworks ─────────────────────────────────────

export async function getAvailableFrameworks() {
	const frameworks = await prisma.frameworks.findMany();
	return frameworks.map((f) => ({
		id: f.id,
		name: f.name,
		description: f.description,
	}));
}

// ── Tool 8: propose_create_model ─────────────────────────────────────────

const ProposeCreateModelParams = Type.Object({
	framework_name: Type.String(),
	model_name: Type.String(),
	reasoning: Type.String(),
});

export async function proposeCreateModel(
	deps: ToolDeps,
	args: Static<typeof ProposeCreateModelParams>,
): Promise<string> {
	const { framework_name, model_name, reasoning } = args;
	deps.emit(`Creating threat model '${model_name}'…`);

	const allFrameworks = await prisma.frameworks.findMany();
	let framework = allFrameworks.find(
		(f) => f.name.toLowerCase() === framework_name.toLowerCase(),
	);
	if (!framework) {
		framework = allFrameworks.find(
			(f) =>
				framework_name.toLowerCase().includes(f.name.toLowerCase()) ||
				f.name.toLowerCase().includes(framework_name.toLowerCase()),
		);
	}
	if (!framework) {
		return `Framework '${framework_name}' not found. Available: ${allFrameworks.map((f) => f.name).join(", ")}. Use the exact name.`;
	}
	const frameworkId = framework.id;

	const existing = await prisma.models.findFirst({
		where: { diagram_id: deps.diagramId, framework_id: frameworkId },
	});
	if (existing) {
		deps.modelId = existing.id;
		return `A model for framework '${framework.name}' already exists (id=${existing.id}). Using it for analysis.`;
	}

	if (
		deps.proposals.some(
			(p) => p.type === "create_model" && p.framework_id === frameworkId,
		)
	) {
		return `Model creation for '${framework.name}' is already proposed.`;
	}

	const proposalId = shortId("prop_mdl");
	deps.proposals.push({
		id: proposalId,
		type: "create_model",
		element_id: "__model__",
		element_type: "model",
		element_label: model_name,
		framework_id: frameworkId,
		framework_name: framework.name,
		name: model_name,
		description: `Create a ${framework.name} threat model for this diagram.`,
		reasoning,
		status: "pending",
	});
	deps.modelId = null;
	deps.frameworkId = frameworkId;
	deps.pendingModelProposalId = proposalId;
	return (
		`[model_proposal_id=${proposalId}] Model creation proposal '${model_name}' (${framework.name}) queued for approval. ` +
		`You MUST pass model_proposal_id="${proposalId}" to every propose_threat and propose_mitigation call that belongs to this ${framework.name} analysis.`
	);
}

// ── Tool: propose_diagram_creation ───────────────────────────────────────

const NODE_TYPES = ["process", "datastore", "external", "boundary"] as const;

// Kept in sync with `frontend/src/components/DiagramRightPanel.tsx`'s
// PROTOCOL_OPTIONS / DATA_TAG_OPTIONS / AUTHENTICATION_OPTIONS /
// AUTHORIZATION_OPTIONS so a flow the agent proposes renders with the exact
// same picker values a human editing it by hand would see.
const PROTOCOLS = [
	"https",
	"http",
	"grpc",
	"websocket",
	"wss",
	"tcp",
	"jdbc",
	"amqp",
	"mqtt",
	"kafka",
	"smtp",
	"ldap",
	"ipc",
	"other",
] as const;
const DATA_TAGS = [
	"pii",
	"credentials",
	"financial",
	"health",
	"proprietary",
	"public",
] as const;
const AUTHENTICATION = [
	"none",
	"api_key",
	"basic",
	"oauth2",
	"jwt",
	"mtls",
	"session_cookie",
	"sso",
	"other",
] as const;
const AUTHORIZATION = ["none", "technical_user", "end_user"] as const;

/**
 * Shared element/flow input shape — used both by `propose_diagram_creation`
 * (editing THIS diagram) and `propose_create_linked_diagram` (editing a
 * separate detail diagram this element drills down into). Factored out so
 * the two tools' reconciliation semantics (create-vs-update by id, boundary
 * placement, edge dedup) can never silently drift apart into two schemas
 * that look similar but behave differently.
 */
const DiagramElementInput = Type.Object({
	id: Type.String({
		description:
			"RECONCILIATION KEY — this is what decides create vs. update, so get it exactly right. If `get_diagram_context` was called first and this element corresponds to one already listed in its `elements` (same real-world component the updated documentation still describes), reuse THAT EXACT existing `id` string verbatim — this updates the existing node's fields in place instead of creating a duplicate. Only when there is no matching existing element, invent a new short, stable, unique slug, e.g. 'web-app' or 'user-db' (must not collide with any id already in `get_diagram_context`'s `elements`/`trust_boundaries`, or it will be treated as an update to that existing item instead of a new one).",
	}),
	label: Type.String(),
	type: Type.Union(NODE_TYPES.map((t) => Type.Literal(t))),
	boundary_id: Type.Optional(
		Type.String({
			description:
				"The `id` of a 'boundary'-type element that this element sits inside (e.g. a process/datastore inside a named VPC/subnet/DMZ boundary) — either a boundary in THIS SAME `elements` list, or (when reconciling against an existing diagram) an EXISTING boundary's real id from `get_diagram_context`'s `trust_boundaries[].id`, to drop a new/updated element into a boundary that's already on the diagram without having to resend that boundary. Omit for elements outside every boundary. Setting this on a boundary element itself NESTS it inside that outer boundary — e.g. a 'VPC' boundary with boundary_id pointing at an outer 'AWS Cloud/Account' boundary, for cloud-managed resources (S3, CloudWatch, ECR, managed queues) that sit outside any VPC/subnet but are still within the cloud provider's account perimeter rather than the public internet. A boundary must never (even transitively) list itself as its own boundary_id.",
		}),
	),
	internet_facing: Type.Optional(
		Type.Boolean({
			description:
				"Whether this element is directly reachable from the public internet — independent of `boundary_id`. Being outside a network boundary (e.g. a managed cloud service like S3/CloudWatch reached over the provider's own backbone) does NOT by itself mean internet-facing; conversely something inside a boundary can still be internet-facing (a public-facing load balancer in a VPC). Infer from any concrete signal in the input: an explicit 'internet-facing'/'public' scheme or listener, a security group/firewall rule allowing 0.0.0.0/0 or ::/0 ingress, a storage bucket/object with public read/list access NOT blocked, a database with 'publicly accessible' set true, an API Gateway with a public (not private) endpoint type. If the input explicitly blocks/denies public access (e.g. all public-access-block flags true) or says 'internal'/'private', set this to false — don't leave it unset just because the resource happens to sit outside a boundary. Omit only when there is truly no signal either way.",
		}),
	),
	encrypted_at_rest: Type.Optional(
		Type.Boolean({
			description:
				"Whether data stored by this element is encrypted at rest. Only meaningful for `type: 'datastore'` — omit entirely for process/external/boundary elements. Set `true` on an explicit 'encryption enabled'/'encrypted' storage flag (e.g. RDS storage_encrypted, S3 default encryption, EBS/volume encryption), `false` when the input explicitly shows encryption disabled or absent, and omit when there's no signal either way — don't assume encrypted by default.",
		}),
	),
	technology: Type.Optional(
		Type.String({
			description:
				"Cosmetic-only slug identifying the concrete vendor/product this element represents, purely to pick a recognizable icon on the canvas — never used for threat analysis. Only set it when the input names (or clearly implies) a SPECIFIC product, not a generic category: a cloud resource type string like `aws_lambda_function`/`aws_rds_instance`/`google_compute_instance`/`azurerm_function_app` → a short kebab-case slug of the product name, e.g. 'aws-lambda', 'aws-rds', 'gcp-compute-engine', 'azure-functions' (provider prefix + product words, lowercase, hyphenated — don't worry about getting the exact internal name right, a close approximation is matched fuzzily). For common self-hosted/OSS technology named explicitly (e.g. 'Postgres database', 'Redis cache', 'Kafka topic', 'nginx reverse proxy', 'Docker container', 'Kubernetes pod') use the bare product name, e.g. 'postgresql', 'redis', 'kafka', 'nginx', 'docker', 'kubernetes'. Omit entirely for generic/unnamed elements ('the API', 'a database', 'the frontend') — never invent a vendor that wasn't stated or implied.",
		}),
	),
});

const DiagramFlowInput = Type.Object({
	from: Type.String({
		description:
			"Source element id — matching one of `elements[].id` in this same call, OR an existing element's real id from `get_diagram_context` when this flow touches something already on the diagram that isn't being changed (no need to resend it in `elements` just to reference it).",
	}),
	to: Type.String({
		description:
			"Target element id — same rule as `from`: one of `elements[].id` here, or an existing element's real id from `get_diagram_context`.",
	}),
	label: Type.Optional(
		Type.String({
			description:
				"SHORT label rendered directly on the diagram edge — 2-5 words max (e.g. 'Login (HTTPS)', 'Reads/writes'). Never a full sentence or a list of endpoints/details; put that in `reasoning` instead. Long labels overlap other elements on the canvas.",
		}),
	),
	protocol: Type.Optional(
		Type.Union(
			PROTOCOLS.map((p) => Type.Literal(p)),
			{
				description:
					"The transport/application protocol this flow uses, when it can be reasonably inferred. Omit if genuinely unknown.",
			},
		),
	),
	encrypted: Type.Optional(
		Type.Boolean({
			description:
				"Whether this flow is encrypted in transit. Infer from protocol when obvious (https/grpc/wss/ipc -> true; http/tcp/amqp/mqtt/kafka/smtp -> false unless stated otherwise).",
		}),
	),
	data_tags: Type.Optional(
		Type.Array(Type.Union(DATA_TAGS.map((d) => Type.Literal(d))), {
			description:
				"What kind(s) of data this flow carries, only when the description makes it reasonably clear (e.g. 'user logs in' -> ['credentials']; 'processes a payment' -> ['financial']). Omit rather than guess.",
		}),
	),
	authentication: Type.Optional(
		Type.Union(
			AUTHENTICATION.map((a) => Type.Literal(a)),
			{
				description:
					"How the CALLER authenticates for this flow, when stated or clearly implied: 'none' (explicitly unauthenticated/anonymous), 'api_key', 'basic' (HTTP basic auth), 'oauth2', 'jwt' (bearer token), 'mtls' (mutual TLS/client cert), 'session_cookie', 'sso' (SAML/enterprise SSO), 'other' (some other named scheme). Omit if the input says nothing about authentication — never default to 'none' just because it wasn't mentioned.",
			},
		),
	),
	authorization: Type.Optional(
		Type.Union(
			AUTHORIZATION.map((a) => Type.Literal(a)),
			{
				description:
					"How access is authorized once authenticated: 'none' (any authenticated caller gets full access, no per-caller check), 'technical_user' (a single shared service-account/role is used regardless of which end user triggered the call — the callee can't distinguish end users), 'end_user' (the end user's own identity/permissions are checked or propagated through, e.g. row-level access control tied to the logged-in user). Omit if genuinely unclear.",
			},
		),
	),
	data_asset_names: Type.Optional(
		Type.Array(Type.String(), {
			description:
				'Named, specific data type(s) this flow carries, when the input names a concrete kind of data (not a generic category) — e.g. "Credit card number", "User email address", "Session token", "Patient diagnosis". These are matched against a shared data-asset catalog by name (case-insensitive) and reused if a matching entry already exists, or created new if not — that decision happens only after the user approves this proposal, never before. Use short, specific, human-readable names (title case, no ids) so they naturally match existing catalog entries instead of creating near-duplicates (e.g. always \'Credit card number\', not sometimes \'Card Number\' and sometimes \'CC number\'). Omit for generic/unnamed data — this is for a NAMED data type the input actually calls out, not a restatement of `data_tags`.',
		}),
	),
});

const ProposeDiagramCreationParams = Type.Object({
	elements: Type.Array(DiagramElementInput, { minItems: 1 }),
	flows: Type.Array(DiagramFlowInput),
	reasoning: Type.Optional(Type.String()),
});

/** Merges a node-update patch into a list by `id`, combining `data`/`width`/`height` rather than letting a second patch for the same id silently overwrite the first (e.g. a resent boundary being both renamed AND grown to fit new children in the same call). */
function mergeNodeUpdate(
	list: NonNullable<Proposal["diagram_node_updates"]>,
	entry: {
		id: string;
		data: Record<string, unknown>;
		width?: number;
		height?: number;
		x?: number;
		y?: number;
		parentId?: string;
	},
): void {
	const existing = list.find((u) => u.id === entry.id);
	if (!existing) {
		list.push(entry);
		return;
	}
	existing.data = { ...existing.data, ...entry.data };
	if (entry.width !== undefined) existing.width = entry.width;
	if (entry.height !== undefined) existing.height = entry.height;
	if (entry.x !== undefined) existing.x = entry.x;
	if (entry.y !== undefined) existing.y = entry.y;
	if (entry.parentId !== undefined) existing.parentId = entry.parentId;
}

/** Result of reconciling a proposed element/flow list against a diagram's current content — the shared core behind both `propose_diagram_creation` and `propose_create_linked_diagram`. */
interface DiagramReconciliation {
	diagramNodes: import("./diagram-layout").LayoutOutputNode[];
	diagramEdges: import("./diagram-layout").LayoutOutputEdge[];
	nodeUpdates: NonNullable<Proposal["diagram_node_updates"]>;
	edgeUpdates: NonNullable<Proposal["diagram_edge_updates"]>;
}

/**
 * Reconciles a proposed element/flow list against `existingData` (an EMPTY
 * `{nodes: [], edges: []}` for a brand-new diagram, or a real diagram's
 * current content for an update) — this is what makes the call a
 * reconciliation against updated documentation instead of a blind append:
 * an element whose `id` matches something already there is an UPDATE (its
 * existing node is patched in place, position untouched), not a new,
 * duplicate node; a flow may reference an existing untouched element by its
 * real id without the caller having to resend that element at all. Returns
 * an `Error: ...`-prefixed string (matching every other tool's error
 * convention) on invalid input instead of the reconciled content.
 */
function reconcileDiagramContent(
	existingData: DiagramData,
	elements: Static<typeof DiagramElementInput>[],
	flows: Static<typeof DiagramFlowInput>[],
): DiagramReconciliation | string {
	const existingNodes = existingData.nodes ?? [];
	const existingEdges = existingData.edges ?? [];
	const existingNodeIds = new Set(
		existingNodes.map((n) => n.id).filter((id): id is string => !!id),
	);
	const existingBoundaryIds = new Set(
		existingNodes
			.filter((n) => n.data?.type === "boundary" && n.id)
			.map((n) => n.id as string),
	);
	const existingNodeById = new Map(
		existingNodes.filter((n) => n.id).map((n) => [n.id as string, n]),
	);
	const existingEdgeByPair = new Map(
		existingEdges.map((e) => [`${e.source ?? ""}->${e.target ?? ""}`, e]),
	);

	const knownIds = new Set([...elements.map((e) => e.id), ...existingNodeIds]);
	const badFlows = flows.filter(
		(f) => !knownIds.has(f.from) || !knownIds.has(f.to),
	);
	if (badFlows.length > 0) {
		return `Error: flow(s) reference unknown element id(s): ${badFlows
			.map((f) => `${f.from} -> ${f.to}`)
			.join(
				", ",
			)}. Every 'from'/'to' must match an 'elements[].id' or an existing element's real id from get_diagram_context.`;
	}

	const boundaryIds = new Set([
		...elements.filter((e) => e.type === "boundary").map((e) => e.id),
		...existingBoundaryIds,
	]);
	const badBoundaryRefs = elements.filter(
		(e) => e.boundary_id && !boundaryIds.has(e.boundary_id),
	);
	if (badBoundaryRefs.length > 0) {
		return `Error: element(s) have an invalid 'boundary_id': ${badBoundaryRefs
			.map((e) => e.id)
			.join(
				", ",
			)}. 'boundary_id' must reference an element with type 'boundary' — new, in this same call, or already existing.`;
	}
	// Boundaries may nest inside other boundaries (boundary_id on a boundary
	// element), but never cyclically — walk each NEW/updated boundary's
	// boundary_id chain and reject if it ever loops back to itself. An
	// existing boundary's own parent chain isn't re-walked here (it was
	// already validated when it was first created, and its parent isn't
	// resolvable from `elements` alone) — the chain simply stops the moment
	// it reaches an id this call didn't declare as a boundary.
	const boundaryParentOf = new Map(
		elements
			.filter((e) => e.type === "boundary")
			.map((e) => [e.id, e.boundary_id] as const),
	);
	const cyclicBoundaries = elements.filter((e) => {
		if (e.type !== "boundary" || !e.boundary_id) return false;
		const seen = new Set<string>();
		let cur: string | undefined = e.id;
		while (cur) {
			if (seen.has(cur)) return true;
			seen.add(cur);
			cur = boundaryParentOf.get(cur);
		}
		return false;
	});
	if (cyclicBoundaries.length > 0) {
		return `Error: boundary nesting forms a cycle involving: ${cyclicBoundaries
			.map((e) => e.id)
			.join(", ")}. A boundary can't (even transitively) contain itself.`;
	}

	const newElements = elements.filter((e) => !existingNodeIds.has(e.id));
	const updateElements = elements.filter((e) => existingNodeIds.has(e.id));

	// Which EXISTING boundary (if any) an existing node's current geometry
	// puts it inside — used below to detect an update-element that declared
	// a DIFFERENT `boundary_id` than where it geometrically sits today, so it
	// can actually be moved there instead of silently keeping its old spot.
	const existingBoundaryNodes = existingNodes.filter(
		(n) => n.data?.type === "boundary" && n.id,
	);
	function currentBoundaryIdOf(node: DiagramNode): string | null {
		const size = {
			w: node.width ?? DEFAULT_NODE_SIZE.w,
			h: node.height ?? DEFAULT_NODE_SIZE.h,
		};
		const cx = (node.position?.x ?? 0) + size.w / 2;
		const cy = (node.position?.y ?? 0) + size.h / 2;
		for (const boundary of existingBoundaryNodes) {
			const bx = boundary.position?.x ?? 0;
			const by = boundary.position?.y ?? 0;
			const bw = boundary.width ?? 0;
			const bh = boundary.height ?? 0;
			if (cx >= bx && cx <= bx + bw && cy >= by && cy <= by + bh) {
				return boundary.id as string;
			}
		}
		return null;
	}

	// New elements dropped straight into an ALREADY-EXISTING boundary skip
	// the fresh dagre layout below — dagre only lays out nodes it's handed in
	// this same call, so it can't place something relative to a boundary box
	// it's never seen. These are placed manually instead, stacked beneath
	// that boundary's current members, growing the boundary to fit. An
	// UPDATE element whose declared `boundary_id` differs from where it
	// geometrically sits today is moved the same way, alongside any brand
	// new element headed for that same boundary in this call.
	const intoExistingBoundary = newElements.filter(
		(e) => e.boundary_id && existingBoundaryIds.has(e.boundary_id),
	);
	const forFreshLayout = newElements.filter(
		(e) => !e.boundary_id || !existingBoundaryIds.has(e.boundary_id),
	);
	const movedIntoExistingBoundary = updateElements.filter(
		(e) =>
			e.boundary_id &&
			existingBoundaryIds.has(e.boundary_id) &&
			e.boundary_id !==
				currentBoundaryIdOf(existingNodeById.get(e.id) as DiagramNode),
	);

	const { nodes: laidOutNodes, edges: laidOutEdges } = computeAutoLayout(
		forFreshLayout.map((e) => ({
			id: e.id,
			label: e.label,
			type: e.type,
			boundaryId: e.boundary_id,
			internetFacing: e.internet_facing,
			encryptedAtRest: e.encrypted_at_rest,
			technology: e.technology,
		})),
		flows.map((f) => ({
			source: f.from,
			target: f.to,
			label: f.label,
			protocol: f.protocol,
			encrypted: f.encrypted,
			dataTags: f.data_tags,
			dataAssetNames: f.data_asset_names,
			authentication: f.authentication,
			authorization: f.authorization,
		})),
	);

	// Fresh layouts always start near the origin — when reconciling against
	// an existing diagram, shift the whole new batch clear of it (to the
	// right) instead of stacking new content directly on top of what's there.
	if (laidOutNodes.length > 0 && existingNodes.length > 0) {
		const OFFSET_MARGIN = 160;
		const existingMaxX = Math.max(
			0,
			...existingNodes.map(
				(n) => (n.position?.x ?? 0) + (n.width ?? DEFAULT_NODE_SIZE.w),
			),
		);
		const dx = existingMaxX + OFFSET_MARGIN;
		for (const n of laidOutNodes) n.position.x += dx;
	}

	// Manually place elements dropped into (or moved into) an existing
	// boundary, and grow that boundary (via a `diagram_node_updates` resize
	// patch) to fit them.
	const nodeUpdates: NonNullable<Proposal["diagram_node_updates"]> = [];
	const manualNodes: import("./diagram-layout").LayoutOutputNode[] = [];
	const INNER_MARGIN = 24;
	const CHILD_GAP = 16;
	const EMPTY_BOUNDARY_FALLBACK = { w: 200, h: 150 }; // mirrors diagram-layout.ts's EMPTY_BOUNDARY_SIZE
	type BoundaryChild =
		| { kind: "new"; element: (typeof intoExistingBoundary)[number] }
		| { kind: "move"; element: (typeof movedIntoExistingBoundary)[number] };
	const byBoundary = new Map<string, BoundaryChild[]>();
	for (const e of intoExistingBoundary) {
		const list = byBoundary.get(e.boundary_id as string) ?? [];
		list.push({ kind: "new", element: e });
		byBoundary.set(e.boundary_id as string, list);
	}
	for (const e of movedIntoExistingBoundary) {
		const list = byBoundary.get(e.boundary_id as string) ?? [];
		list.push({ kind: "move", element: e });
		byBoundary.set(e.boundary_id as string, list);
	}
	for (const [boundaryId, children] of byBoundary) {
		const boundary = existingNodeById.get(boundaryId);
		if (!boundary) continue; // validated above via boundaryIds; defensive only
		const bx = boundary.position?.x ?? 0;
		const by = boundary.position?.y ?? 0;
		const bw = boundary.width ?? EMPTY_BOUNDARY_FALLBACK.w;
		const bh = boundary.height ?? EMPTY_BOUNDARY_FALLBACK.h;
		const rowY = by + bh + CHILD_GAP; // stack members below current contents
		let cursorX = bx + INNER_MARGIN;
		for (const child of children) {
			const e = child.element;
			const data = buildNodeData({
				id: e.id,
				label: e.label,
				type: e.type,
				internetFacing: e.internet_facing,
				encryptedAtRest: e.encrypted_at_rest,
				technology: e.technology,
			});
			if (child.kind === "new") {
				manualNodes.push({
					id: e.id,
					type: "custom",
					// Relative to the boundary's own (absolute) position — same
					// contract as computeAutoLayout's parented nodes, so React
					// Flow actually treats this as a child of that boundary.
					position: { x: cursorX - bx, y: rowY - by },
					parentId: boundaryId,
					extent: "parent",
					data,
					zIndex: 10,
				});
			} else {
				mergeNodeUpdate(nodeUpdates, {
					id: e.id,
					data,
					x: cursorX - bx,
					y: rowY - by,
					parentId: boundaryId,
				});
			}
			cursorX += DEFAULT_NODE_SIZE.w + CHILD_GAP;
		}
		mergeNodeUpdate(nodeUpdates, {
			id: boundaryId,
			data: {},
			width: Math.max(bw, cursorX - bx + INNER_MARGIN - CHILD_GAP),
			height: rowY - by + DEFAULT_NODE_SIZE.h + INNER_MARGIN,
		});
	}

	// Elements that already exist elsewhere on the diagram (by id) are
	// updates — patch their `data` in place. Position stays put UNLESS the
	// element was just moved into a different existing boundary above (that
	// already queued its own `x`/`y` patch via `mergeNodeUpdate`, merged onto
	// here for the same id). Moving an existing element into a BRAND NEW
	// boundary created in this same call isn't repositioned — dagre lays out
	// only genuinely new elements — dismiss and recreate it under a new id
	// for that case.
	const movedIds = new Set(movedIntoExistingBoundary.map((e) => e.id));
	for (const e of updateElements) {
		if (movedIds.has(e.id)) continue; // position+data already queued above
		mergeNodeUpdate(nodeUpdates, {
			id: e.id,
			data: buildNodeData({
				id: e.id,
				label: e.label,
				type: e.type,
				internetFacing: e.internet_facing,
				encryptedAtRest: e.encrypted_at_rest,
				technology: e.technology,
			}),
		});
	}

	// Flows that already exist between the same two elements (by
	// source+target pair) are updates too — merge onto the existing edge
	// instead of drawing a second parallel edge for the same connection.
	const diagramEdges: import("./diagram-layout").LayoutOutputEdge[] = [];
	const edgeUpdates: NonNullable<Proposal["diagram_edge_updates"]> = [];
	const seenNewPairs = new Set<string>();
	for (const edge of laidOutEdges) {
		const pairKey = `${edge.source}->${edge.target}`;
		if (existingEdgeByPair.has(pairKey)) {
			edgeUpdates.push({
				source: edge.source,
				target: edge.target,
				label: edge.label,
				data: edge.data,
			});
		} else if (!seenNewPairs.has(pairKey)) {
			seenNewPairs.add(pairKey);
			diagramEdges.push(edge);
		}
	}

	return {
		diagramNodes: [...laidOutNodes, ...manualNodes],
		diagramEdges,
		nodeUpdates,
		edgeUpdates,
	};
}

export async function proposeDiagramCreation(
	deps: ToolDeps,
	args: Static<typeof ProposeDiagramCreationParams>,
): Promise<string> {
	const { elements, flows, reasoning } = args;
	deps.emit(
		`Laying out ${elements.length} elements and ${flows.length} data flows…`,
	);

	const existingDiagram = await prisma.diagrams.findUnique({
		where: { id: deps.diagramId },
		select: { diagram_data: true },
	});
	const existingData = (existingDiagram?.diagram_data ?? {}) as DiagramData;

	const result = reconcileDiagramContent(existingData, elements, flows);
	if (typeof result === "string") return result;
	const { diagramNodes, diagramEdges, nodeUpdates, edgeUpdates } = result;

	const proposalId = shortId("prop_dia");
	const newCount = diagramNodes.length;
	const updateCount = nodeUpdates.length;
	deps.proposals.push({
		id: proposalId,
		type: "create_diagram",
		element_id: "__diagram__",
		element_type: "diagram",
		name: `${newCount} new element${newCount === 1 ? "" : "s"}, ${updateCount} updated, ${diagramEdges.length} new flow${diagramEdges.length === 1 ? "" : "s"}`,
		description: elements.map((e) => e.label).join(", "),
		reasoning,
		diagram_nodes: diagramNodes,
		diagram_edges: diagramEdges,
		...(nodeUpdates.length > 0 && { diagram_node_updates: nodeUpdates }),
		...(edgeUpdates.length > 0 && { diagram_edge_updates: edgeUpdates }),
		status: "pending",
	});

	return `[diagram_proposal_id=${proposalId}] Diagram proposal queued for approval: ${newCount} new element(s), ${updateCount} updated existing element(s), ${diagramEdges.length} new flow(s), ${edgeUpdates.length} updated existing flow(s).`;
}

// ── Tool 8b: propose_create_linked_diagram ───────────────────────────────

const ProposeCreateLinkedDiagramParams = Type.Object({
	parent_element_id: Type.String({
		description:
			"The real id (from get_diagram_context's `elements[].id`) of a process/datastore/external element on THIS diagram whose internals the new diagram models — e.g. a 'Payment API' element gets its own diagram showing the services/datastores inside it. Never a boundary — boundaries aren't drill-down targets, they're containers on the SAME diagram (use boundary_id in propose_diagram_creation for those).",
	}),
	diagram_name: Type.String({
		description:
			"Name for the detail diagram, e.g. 'Payment API — Internal Architecture'. Only takes effect the first time this element gets a linked diagram (creating it) — ignored on a later call that updates an already-linked diagram, which keeps its existing name.",
	}),
	elements: Type.Array(DiagramElementInput, { minItems: 1 }),
	flows: Type.Array(DiagramFlowInput),
	reasoning: Type.String(),
});

export async function proposeCreateLinkedDiagram(
	deps: ToolDeps,
	args: Static<typeof ProposeCreateLinkedDiagramParams>,
): Promise<string> {
	const { parent_element_id, diagram_name, elements, flows, reasoning } = args;

	const parentDiagram = await prisma.diagrams.findUnique({
		where: { id: deps.diagramId },
	});
	const parentData = (parentDiagram?.diagram_data ?? {}) as DiagramData;
	const parentNode = (parentData.nodes ?? []).find(
		(n) => n.id === parent_element_id,
	);
	if (!parentNode) {
		return `Error: '${parent_element_id}' is not a real element id on this diagram. Use the exact id from get_diagram_context's elements[].id.`;
	}
	if (parentNode.data?.type === "boundary") {
		return "Error: a boundary can't have a linked detail diagram — pick the process/datastore/external element you're detailing instead.";
	}

	// Already linked to a diagram? Reconcile INTO that existing one (an
	// update, e.g. re-running over refreshed documentation for the same
	// sub-system) instead of spinning up a second, orphaned detail diagram
	// for the same element.
	const existingLinkedId = parentNode.data?.linkedDiagramId as
		| number
		| undefined;
	let existingData: DiagramData = { nodes: [], edges: [] };
	if (existingLinkedId) {
		const linked = await prisma.diagrams.findUnique({
			where: { id: existingLinkedId },
			select: { diagram_data: true },
		});
		if (linked) existingData = (linked.diagram_data ?? {}) as DiagramData;
	}

	deps.emit(
		existingLinkedId
			? `Updating the linked diagram for '${parentNode.data?.label ?? parent_element_id}'…`
			: `Creating a new linked diagram for '${parentNode.data?.label ?? parent_element_id}'…`,
	);

	const result = reconcileDiagramContent(existingData, elements, flows);
	if (typeof result === "string") return result;
	const { diagramNodes, diagramEdges, nodeUpdates, edgeUpdates } = result;

	const proposalId = shortId("prop_ldia");
	deps.proposals.push({
		id: proposalId,
		type: "create_linked_diagram",
		element_id: parent_element_id,
		element_type: (parentNode.data?.type as string) ?? "process",
		element_label: parentNode.data?.label ?? parent_element_id,
		name: diagram_name,
		reasoning,
		...(existingLinkedId !== undefined && {
			target_diagram_id: existingLinkedId,
		}),
		diagram_nodes: diagramNodes,
		diagram_edges: diagramEdges,
		...(nodeUpdates.length > 0 && { diagram_node_updates: nodeUpdates }),
		...(edgeUpdates.length > 0 && { diagram_edge_updates: edgeUpdates }),
		status: "pending",
	});

	return existingLinkedId
		? `[diagram_proposal_id=${proposalId}] Update to the existing linked diagram (id ${existingLinkedId}) for '${parent_element_id}' queued for approval: ${diagramNodes.length} new element(s), ${nodeUpdates.length} updated.`
		: `[diagram_proposal_id=${proposalId}] New linked diagram '${diagram_name}' for '${parent_element_id}' queued for approval: ${diagramNodes.length} element(s), ${diagramEdges.length} flow(s). Only created and linked once approved.`;
}

// ── Tool 9: propose_custom_threat ────────────────────────────────────────

const ProposeCustomThreatParams = Type.Object({
	element_id: Type.String(),
	element_type: Type.String(),
	name: Type.String(),
	description: Type.String(),
	category: Type.String(),
	reasoning: Type.String(),
	model_proposal_id: Type.Optional(Type.String({ default: "" })),
	likelihood: Type.Optional(
		Type.Union([Type.Integer(), Type.Null()], {
			description:
				"How likely this specific threat is to be exploited on THIS element/flow, 1 (rare) to 5 (near-certain) — judge from the diagram's actual signals. Set this for every threat during regular analysis — omit only when genuinely unjudgeable.",
		}),
	),
	impact: Type.Optional(
		Type.Union([Type.Integer(), Type.Null()], {
			description:
				"How severe the consequence would be if exploited, 1 (negligible) to 5 (catastrophic). Set this for every threat during regular analysis — omit only when genuinely unjudgeable.",
		}),
	),
	risk_comment: Type.Optional(
		Type.String({
			description:
				"A short (1-2 sentence) justification for the score, ONLY when it isn't already obvious from `reasoning`. Omit when self-evident.",
		}),
	),
});

export async function proposeCustomThreat(
	deps: ToolDeps,
	args: Static<typeof ProposeCustomThreatParams>,
): Promise<string> {
	const { element_id, element_type, name, description, category, reasoning } =
		args;
	const modelProposalId = args.model_proposal_id ?? "";
	const likelihood = args.likelihood ?? null;
	const impact = args.impact ?? null;

	if (
		deps.proposals.some(
			(p) =>
				p.type === "suggest_kb_threat" &&
				p.element_id === element_id &&
				(p.name ?? "").toLowerCase() === name.toLowerCase(),
		)
	) {
		return `Skipped — custom threat '${name}' already proposed for ${element_id}`;
	}

	deps.emit(`Proposing new threat: ${name}…`);
	const riskScore = likelihood && impact ? likelihood * impact : null;
	// Used to hard-code `severity = "critical"` whenever likelihood/impact
	// were absent (a real bug ported byte-for-byte from the now-retired
	// Python source, see docs/bun-migration-findings.md #37) instead of
	// leaving it unset like every other proposal type does. Fixed to match.
	const severity = riskScore !== null ? severityForRiskScore(riskScore) : null;

	const proposalId = shortId("prop_ct");
	deps.proposals.push({
		id: proposalId,
		type: "suggest_kb_threat",
		element_id,
		element_type,
		element_label: await getElementLabel(deps, element_id),
		name,
		description,
		category,
		framework_id: deps.frameworkId,
		model_id: deps.modelId,
		pending_model_proposal_id: modelProposalId || deps.pendingModelProposalId,
		reasoning,
		likelihood,
		impact,
		risk_score: riskScore,
		severity,
		risk_comment: args.risk_comment ?? null,
		status: "pending",
	});
	return `Custom threat suggestion '${name}' registered as ${proposalId} (will add to KB on approval)`;
}

// ── Tool 10: propose_custom_mitigation ───────────────────────────────────

const ProposeCustomMitigationParams = Type.Object({
	element_id: Type.String(),
	element_type: Type.String(),
	name: Type.String(),
	description: Type.String(),
	category: Type.String(),
	reasoning: Type.String(),
	for_threat_proposal_id: Type.Optional(Type.String({ default: "" })),
	model_proposal_id: Type.Optional(Type.String({ default: "" })),
});

export async function proposeCustomMitigation(
	deps: ToolDeps,
	args: Static<typeof ProposeCustomMitigationParams>,
): Promise<string> {
	const { element_id, element_type, name, description, category, reasoning } =
		args;
	const forThreatProposalId = args.for_threat_proposal_id ?? "";
	const modelProposalId = args.model_proposal_id ?? "";

	if (
		deps.proposals.some(
			(p) =>
				p.type === "suggest_kb_mitigation" &&
				p.element_id === element_id &&
				(p.name ?? "").toLowerCase() === name.toLowerCase(),
		)
	) {
		return `Skipped — custom mitigation '${name}' already proposed for ${element_id}`;
	}

	deps.emit(`Proposing new mitigation: ${name}…`);
	let linkedThreatKbId: number | undefined;
	if (forThreatProposalId) {
		const linked = deps.proposals.find((p) => p.id === forThreatProposalId);
		linkedThreatKbId = linked?.threat_id;
	}

	const proposalId = shortId("prop_cm");
	deps.proposals.push({
		id: proposalId,
		type: "suggest_kb_mitigation",
		element_id,
		element_type,
		element_label: await getElementLabel(deps, element_id),
		name,
		description,
		category,
		framework_id: deps.frameworkId,
		model_id: deps.modelId,
		pending_model_proposal_id: modelProposalId || deps.pendingModelProposalId,
		reasoning,
		for_threat_proposal_id: forThreatProposalId || null,
		linked_threat_kb_id: linkedThreatKbId ?? null,
		status: "pending",
	});
	return `Custom mitigation suggestion '${name}' registered as ${proposalId} (will add to KB on approval)`;
}

// ── Tool 11: propose_risk_update ──────────────────────────────────────────

const ProposeRiskUpdateParams = Type.Object({
	diagram_threat_id: Type.Integer(),
	threat_name: Type.String(),
	likelihood: Type.Integer(),
	impact: Type.Integer(),
	reasoning: Type.String(),
});

export async function proposeRiskUpdate(
	deps: ToolDeps,
	args: Static<typeof ProposeRiskUpdateParams>,
): Promise<string> {
	const { diagram_threat_id, threat_name, reasoning } = args;
	const dt = await prisma.diagram_threats.findFirst({
		where: { id: diagram_threat_id, diagram_id: deps.diagramId },
	});
	if (!dt)
		return `Error: DiagramThreat #${diagram_threat_id} not found on this diagram`;

	if (
		deps.proposals.some(
			(p) =>
				p.type === "update_risk" && p.diagram_threat_id === diagram_threat_id,
		)
	) {
		return `Skipped — risk update for threat #${diagram_threat_id} already proposed`;
	}

	deps.emit(`Scoring risk for '${threat_name}'…`);
	const likelihood = Math.max(1, Math.min(5, args.likelihood));
	const impact = Math.max(1, Math.min(5, args.impact));
	const [riskScore, severity] = calculateRisk(likelihood, impact);

	const resolvedLabel = await getElementLabel(deps, dt.element_id);
	const proposalId = shortId("prop_ru");
	deps.proposals.push({
		id: proposalId,
		type: "update_risk",
		element_id: dt.element_id,
		element_type: dt.element_type || "process",
		element_label: resolvedLabel,
		diagram_threat_id,
		name: threat_name,
		description: `Set risk: Likelihood ${likelihood}/5 × Impact ${impact}/5 = ${riskScore} (${severity})`,
		likelihood,
		impact,
		risk_score: riskScore,
		severity,
		reasoning,
		status: "pending",
	});
	return `Risk update proposal for '${threat_name}' registered as ${proposalId} (L=${likelihood}, I=${impact}, score=${riskScore}, ${severity})`;
}

// ── Tool 12: propose_removal ──────────────────────────────────────────────

const ProposeRemovalParams = Type.Object({
	item_type: Type.String(),
	diagram_item_id: Type.Integer(),
	element_id: Type.String(),
	name: Type.String(),
	reasoning: Type.String(),
});

export async function proposeRemoval(
	deps: ToolDeps,
	args: Static<typeof ProposeRemovalParams>,
): Promise<string> {
	const { item_type, diagram_item_id, element_id, name, reasoning } = args;
	if (item_type !== "threat" && item_type !== "mitigation") {
		return "Error: item_type must be 'threat' or 'mitigation'";
	}
	if (
		deps.proposals.some(
			(p) =>
				p.type === `remove_${item_type}` &&
				p.diagram_item_id === diagram_item_id,
		)
	) {
		return `Skipped — removal of ${item_type} #${diagram_item_id} already proposed`;
	}

	deps.emit(`Proposing removal of ${item_type} '${name}'…`);
	const proposalId = shortId("prop_rem");
	deps.proposals.push({
		id: proposalId,
		type: `remove_${item_type}`,
		element_id,
		element_label: await getElementLabel(deps, element_id),
		element_type: "unknown",
		diagram_item_id,
		name,
		description: `Remove existing ${item_type} from this element.`,
		reasoning,
		status: "pending",
	});
	return `Removal proposal for ${item_type} '${name}' registered as ${proposalId}`;
}

// ── Tool 12b: propose_diagram_removal ───────────────────────────────────────

const ProposeDiagramRemovalParams = Type.Object({
	node_ids: Type.Array(
		Type.String({
			description:
				"A real, existing element id — from get_diagram_context's `elements[].id` or `trust_boundaries[].id` — for something the updated documentation no longer describes.",
		}),
		{
			minItems: 1,
			description:
				"Explicit list of existing diagram elements to delete. Never inferred from an element simply being absent from a new proposal — removal only ever happens when this tool is called with the element's real id, so an incomplete or partial re-description of the system can't silently wipe out unrelated parts of the diagram.",
		},
	),
	reasoning: Type.String(),
});

export async function proposeDiagramRemoval(
	deps: ToolDeps,
	args: Static<typeof ProposeDiagramRemovalParams>,
): Promise<string> {
	const { node_ids, reasoning } = args;

	const diagram = await prisma.diagrams.findUnique({
		where: { id: deps.diagramId },
	});
	const data = (diagram?.diagram_data ?? {}) as DiagramData;
	const existingIds = new Set(
		(data.nodes ?? []).map((n) => n.id).filter((id): id is string => !!id),
	);
	const unknownIds = node_ids.filter((id) => !existingIds.has(id));
	if (unknownIds.length > 0) {
		return `Error: unknown element id(s), not present in the current diagram: ${unknownIds.join(", ")}. Use the real id from get_diagram_context.`;
	}

	const alreadyProposed = new Set(
		deps.proposals
			.filter((p) => p.type === "remove_diagram_node")
			.flatMap((p) => p.diagram_node_removals ?? []),
	);
	const newIds = node_ids.filter((id) => !alreadyProposed.has(id));
	if (newIds.length === 0) {
		return "Skipped — removal of these element(s) already proposed.";
	}

	deps.emit(
		`Proposing removal of ${newIds.length} diagram element${newIds.length === 1 ? "" : "s"}…`,
	);
	const proposalId = shortId("prop_rmdia");
	deps.proposals.push({
		id: proposalId,
		type: "remove_diagram_node",
		element_id: "__diagram__",
		element_type: "diagram",
		name: `Remove ${newIds.length} element${newIds.length === 1 ? "" : "s"}`,
		description: newIds.join(", "),
		reasoning,
		diagram_node_removals: newIds,
		status: "pending",
	});
	return `[diagram_removal_proposal_id=${proposalId}] Removal of ${newIds.length} element(s) (and any data flow touching them) queued for approval.`;
}

// ── Tools 13-14: batch proposals ─────────────────────────────────────────

const ThreatBatchItem = Type.Object({
	element_id: Type.String(),
	element_type: Type.String(),
	threat_id: Type.Integer(),
	reasoning: Type.String(),
	confidence: Type.Optional(Type.String({ default: "medium" })),
	model_proposal_id: Type.Optional(Type.String({ default: "" })),
	likelihood: Type.Optional(
		Type.Union([Type.Integer(), Type.Null()], {
			description:
				"How likely this specific threat is to be exploited on THIS element/flow, 1 (rare) to 5 (near-certain) — judge from the diagram's actual signals (internet-facing?, authentication/authorization present?, encryption in transit/at rest?, how exposed or well-guarded the entry point really is), not a generic per-category default. Set this for every threat you propose during regular analysis — omit only when the diagram genuinely gives no signal either way to judge from.",
		}),
	),
	impact: Type.Optional(
		Type.Union([Type.Integer(), Type.Null()], {
			description:
				"How severe the consequence would be if this threat WERE exploited, 1 (negligible) to 5 (catastrophic) — judge from what's actually at stake on this element/flow (data sensitivity tags/named data assets, blast radius, whether this is a single user's data vs. the whole system/all users). Set this for every threat you propose during regular analysis — omit only when genuinely unjudgeable from the diagram.",
		}),
	),
	risk_comment: Type.Optional(
		Type.String({
			description:
				"A short (1-2 sentence) justification for the likelihood/impact score, ONLY when the score isn't already obvious from `reasoning` — e.g. a borderline call between two scores, or a specific factor (a compensating control, an unusual exposure) a human reviewer should know about before accepting the score as-is. Omit when the score is self-evident.",
		}),
	),
	translated_name: Type.Optional(
		Type.String({
			description:
				"This KB threat's `name`, translated into the language you're responding in. Required whenever you're responding in a non-English language — the catalog is English-only. Omit when responding in English.",
		}),
	),
	translated_description: Type.Optional(
		Type.String({
			description:
				"This KB threat's `description`, translated the same way as `translated_name`. Omit when responding in English.",
		}),
	),
});
const ProposeThreatsBatchParams = Type.Object({
	items: Type.Array(ThreatBatchItem),
});

export async function proposeThreatsBatch(
	deps: ToolDeps,
	args: Static<typeof ProposeThreatsBatchParams>,
): Promise<string> {
	const items = args.items;
	if (!items.length) return "No threat items provided — nothing to propose.";

	const threatIds = [...new Set(items.map((i) => i.threat_id))];
	const threatRows = threatIds.length
		? await prisma.threats.findMany({ where: { id: { in: threatIds } } })
		: [];
	const threatMap = new Map(threatRows.map((t) => [t.id, t]));

	const existingPairs = new Set<string>();
	for (const dt of await prisma.diagram_threats.findMany({
		where: { diagram_id: deps.diagramId },
	})) {
		existingPairs.add(`${dt.element_id}:${dt.threat_id}`);
	}
	for (const msg of await prisma.ai_messages.findMany({
		where: { conversation_id: deps.conversationId },
	})) {
		for (const p of (msg.proposals ?? []) as unknown as Proposal[]) {
			if (
				p.type === "threat" &&
				(p.status === "pending" || p.status === "approved")
			)
				existingPairs.add(`${p.element_id}:${p.threat_id}`);
		}
	}

	const registered: string[] = [];
	let skipped = 0;
	let frameworkMismatch = 0;
	for (const item of items) {
		const key = `${item.element_id}:${item.threat_id}`;
		if (
			existingPairs.has(key) ||
			deps.proposals.some(
				(p) =>
					p.type === "threat" &&
					p.element_id === item.element_id &&
					p.threat_id === item.threat_id,
			)
		) {
			skipped += 1;
			continue;
		}
		const threat = threatMap.get(item.threat_id);
		// See the identical check in `proposeThreat` — enforced here too since
		// this batch tool is the one the system prompt actually mandates.
		if (
			deps.frameworkId != null &&
			threat &&
			threat.framework_id !== deps.frameworkId
		) {
			frameworkMismatch += 1;
			continue;
		}
		const proposalId = shortId("prop_t");
		const confidence = item.confidence ?? "medium";
		const likelihood = item.likelihood ?? null;
		const impact = item.impact ?? null;
		const [riskScore, severity] = calculateRisk(likelihood, impact);
		deps.proposals.push({
			id: proposalId,
			type: "threat",
			element_id: item.element_id,
			element_type: item.element_type,
			element_label: await getElementLabel(deps, item.element_id),
			threat_id: item.threat_id,
			name:
				item.translated_name ||
				(threat ? threat.name : `Threat #${item.threat_id}`),
			description: item.translated_description ?? threat?.description ?? "",
			category: threat?.category ?? null,
			model_id: deps.modelId,
			pending_model_proposal_id:
				item.model_proposal_id || deps.pendingModelProposalId,
			reasoning: item.reasoning,
			confidence: ["low", "medium", "high"].includes(confidence)
				? confidence
				: "medium",
			likelihood,
			impact,
			risk_score: riskScore,
			severity,
			risk_comment: item.risk_comment ?? null,
			status: "pending",
		});
		registered.push(proposalId);
		existingPairs.add(key);
	}

	deps.emit(
		`Registered ${registered.length} threat proposals (${skipped} skipped as duplicates, ${frameworkMismatch} skipped as wrong framework)…`,
	);
	return (
		`Registered ${registered.length} threats, skipped ${skipped} duplicates` +
		(frameworkMismatch
			? `, skipped ${frameworkMismatch} belonging to a different framework than the active model (id from a KB search on the wrong framework, or a Component Library curated id outside it — use get_knowledge_base_threats for valid ids)`
			: "") +
		`. IDs: ${registered.join(", ")}`
	);
}

const MitigationBatchItem = Type.Object({
	element_id: Type.String(),
	element_type: Type.String(),
	mitigation_id: Type.Integer(),
	reasoning: Type.String(),
	confidence: Type.Optional(Type.String({ default: "medium" })),
	for_threat_proposal_id: Type.Optional(Type.String({ default: "" })),
	model_proposal_id: Type.Optional(Type.String({ default: "" })),
	translated_name: Type.Optional(
		Type.String({
			description:
				"This KB mitigation's `name`, translated into the language you're responding in. Required whenever you're responding in a non-English language. Omit when responding in English.",
		}),
	),
	translated_description: Type.Optional(
		Type.String({
			description:
				"This KB mitigation's `description`, translated the same way as `translated_name`. Omit when responding in English.",
		}),
	),
});
const ProposeMitigationsBatchParams = Type.Object({
	items: Type.Array(MitigationBatchItem),
});

export async function proposeMitigationsBatch(
	deps: ToolDeps,
	args: Static<typeof ProposeMitigationsBatchParams>,
): Promise<string> {
	const items = args.items;
	if (!items.length)
		return "No mitigation items provided — nothing to propose.";

	const mitIds = [...new Set(items.map((i) => i.mitigation_id))];
	const mitRows = mitIds.length
		? await prisma.mitigations.findMany({ where: { id: { in: mitIds } } })
		: [];
	const mitMap = new Map(mitRows.map((m) => [m.id, m]));

	const existingPairs = new Set<string>();
	for (const dm of await prisma.diagram_mitigations.findMany({
		where: { diagram_id: deps.diagramId },
	})) {
		existingPairs.add(`${dm.element_id}:${dm.mitigation_id}`);
	}
	for (const msg of await prisma.ai_messages.findMany({
		where: { conversation_id: deps.conversationId },
	})) {
		for (const p of (msg.proposals ?? []) as unknown as Proposal[]) {
			if (
				p.type === "mitigation" &&
				(p.status === "pending" || p.status === "approved")
			)
				existingPairs.add(`${p.element_id}:${p.mitigation_id}`);
		}
	}

	const registered: string[] = [];
	let skipped = 0;
	let frameworkMismatch = 0;
	for (const item of items) {
		const key = `${item.element_id}:${item.mitigation_id}`;
		if (
			existingPairs.has(key) ||
			deps.proposals.some(
				(p) =>
					p.type === "mitigation" &&
					p.element_id === item.element_id &&
					p.mitigation_id === item.mitigation_id,
			)
		) {
			skipped += 1;
			continue;
		}

		const mit = mitMap.get(item.mitigation_id);
		// See the identical check in `proposeMitigation`/`proposeThreatsBatch`.
		if (
			deps.frameworkId != null &&
			mit &&
			mit.framework_id !== deps.frameworkId
		) {
			frameworkMismatch += 1;
			continue;
		}

		let linkedThreatKbId: number | undefined;
		if (item.for_threat_proposal_id) {
			const linked = deps.proposals.find(
				(p) => p.id === item.for_threat_proposal_id && p.type === "threat",
			);
			linkedThreatKbId = linked?.threat_id;
		}

		const proposalId = shortId("prop_m");
		const confidence = item.confidence ?? "medium";
		deps.proposals.push({
			id: proposalId,
			type: "mitigation",
			element_id: item.element_id,
			element_type: item.element_type,
			element_label: await getElementLabel(deps, item.element_id),
			mitigation_id: item.mitigation_id,
			name:
				item.translated_name ||
				(mit ? mit.name : `Mitigation #${item.mitigation_id}`),
			description: item.translated_description ?? mit?.description ?? "",
			category: mit?.category ?? null,
			model_id: deps.modelId,
			pending_model_proposal_id:
				item.model_proposal_id || deps.pendingModelProposalId,
			reasoning: item.reasoning,
			confidence: ["low", "medium", "high"].includes(confidence)
				? confidence
				: "medium",
			for_threat_proposal_id: item.for_threat_proposal_id || null,
			linked_threat_kb_id: linkedThreatKbId ?? null,
			status: "pending",
		});
		registered.push(proposalId);
		existingPairs.add(key);
	}

	deps.emit(
		`Registered ${registered.length} mitigation proposals (${skipped} skipped as duplicates, ${frameworkMismatch} skipped as wrong framework)…`,
	);
	return (
		`Registered ${registered.length} mitigations, skipped ${skipped} duplicates` +
		(frameworkMismatch
			? `, skipped ${frameworkMismatch} belonging to a different framework than the active model — use get_knowledge_base_mitigations for valid ids`
			: "") +
		`. IDs: ${registered.join(", ")}`
	);
}

// ── Tool 15: get_models_for_diagram ──────────────────────────────────────

export async function getModelsForDiagram(deps: ToolDeps) {
	deps.emit("Checking available threat models for this diagram…");
	const models = await prisma.models.findMany({
		where: { diagram_id: deps.diagramId },
	});
	const frameworkIds = [...new Set(models.map((m) => m.framework_id))];
	const frameworks = frameworkIds.length
		? await prisma.frameworks.findMany({ where: { id: { in: frameworkIds } } })
		: [];
	const fwMap = new Map(frameworks.map((f) => [f.id, f]));
	return models.map((m) => ({
		model_id: m.id,
		model_name: m.name,
		framework_id: m.framework_id,
		framework_name: fwMap.get(m.framework_id)?.name ?? "Unknown",
		is_active: m.id === deps.modelId,
	}));
}

// ── Tool 16: switch_model_context ────────────────────────────────────────

const SwitchModelContextParams = Type.Object({ model_id: Type.Integer() });

export async function switchModelContext(
	deps: ToolDeps,
	args: Static<typeof SwitchModelContextParams>,
) {
	const model = await prisma.models.findFirst({
		where: { id: args.model_id, diagram_id: deps.diagramId },
	});
	if (!model)
		return { error: `Model ${args.model_id} not found for this diagram` };

	deps.modelId = args.model_id;
	deps.frameworkId = model.framework_id;
	deps.pendingModelProposalId = null;

	const fw = await prisma.frameworks.findUnique({
		where: { id: model.framework_id },
	});
	deps.emit(
		`Switched to model '${model.name}' (${fw?.name ?? "Unknown framework"})…`,
	);
	return {
		switched_to_model_id: args.model_id,
		framework_id: model.framework_id,
		framework_name: fw?.name ?? "Unknown",
		model_name: model.name,
	};
}

// ── Tool registry ─────────────────────────────────────────────────────────

export interface ToolSpec {
	name: string;
	description: string;
	parameters: ReturnType<typeof Type.Object>;
	execute: (deps: ToolDeps, args: Record<string, unknown>) => Promise<unknown>;
}

const NO_PARAMS = Type.Object({});

export const TOOLS: ToolSpec[] = [
	{
		name: "get_diagram_context",
		description: "Get all elements and data flows in the current diagram.",
		parameters: NO_PARAMS,
		execute: (deps) => getDiagramContext(deps),
	},
	{
		name: "get_linked_diagram_context",
		description:
			"Same as get_diagram_context, but for the drill-down diagram already linked to one element on THIS diagram (an element whose `linked_diagram` field from get_diagram_context is non-null). Call this BEFORE propose_create_linked_diagram whenever you're updating an element's EXISTING linked diagram (not creating a new one) — you need its real element ids to reconcile against, same reason propose_diagram_creation needs get_diagram_context first.",
		parameters: GetLinkedDiagramContextParams,
		execute: (deps, args) =>
			getLinkedDiagramContext(
				deps,
				args as Static<typeof GetLinkedDiagramContextParams>,
			),
	},
	{
		name: "get_existing_diagram_analysis",
		description:
			"Return all threats and mitigations ALREADY attached to this diagram's elements. Call this FIRST so you do not re-propose anything that already exists.",
		parameters: NO_PARAMS,
		execute: (deps) => getExistingDiagramAnalysis(deps),
	},
	{
		name: "get_knowledge_base_threats",
		description:
			"Load all threats from the knowledge base for the active framework. Call this once before proposing any threats.",
		parameters: NO_PARAMS,
		execute: (deps) => getKnowledgeBaseThreats(deps),
	},
	{
		name: "get_knowledge_base_mitigations",
		description:
			"Load all mitigations from the knowledge base for the active framework. Call this once before proposing any mitigations.",
		parameters: NO_PARAMS,
		execute: (deps) => getKnowledgeBaseMitigations(deps),
	},
	{
		name: "propose_threat",
		description:
			'Register a threat proposal for the user to review and approve. Set confidence to "high", "medium", or "low" based on how certain you are this threat applies. Set model_proposal_id to the [model_proposal_id=...] value returned by propose_create_model when this threat belongs to a model that is pending creation (multi-framework analysis). Prefer propose_threats_batch for more than one threat — call this only for a single, standalone proposal. Set likelihood and impact for every threat (see their own field docs for the rubric) — this is part of a complete risk assessment, not optional; add risk_comment only when the score needs a human-readable justification beyond `reasoning`.',
		parameters: ProposeThreatParams,
		execute: (deps, args) =>
			proposeThreat(deps, args as Static<typeof ProposeThreatParams>),
	},
	{
		name: "propose_mitigation",
		description:
			'Register a mitigation proposal. Set confidence to "high", "medium", or "low". Set for_threat_proposal_id to the ID of the threat proposal this mitigation addresses. Set model_proposal_id to the [model_proposal_id=...] value from propose_create_model when this mitigation belongs to a model that is pending creation (multi-framework analysis).',
		parameters: ProposeMitigationParams,
		execute: (deps, args) =>
			proposeMitigation(deps, args as Static<typeof ProposeMitigationParams>),
	},
	{
		name: "get_available_frameworks",
		description:
			"List all available threat modeling frameworks (e.g. STRIDE, OWASP, LINDDUN). Call this when model_id is None to choose a framework before proposing model creation.",
		parameters: NO_PARAMS,
		execute: () => getAvailableFrameworks(),
	},
	{
		name: "propose_create_model",
		description:
			'Propose creating a threat model container for this diagram. IMPORTANT: Pass framework_name as the EXACT name string returned by get_available_frameworks (e.g. "OWASP Top 10", "STRIDE", "PASTA"). Do NOT pass a numeric ID. Only call this when no model exists for the requested framework.',
		parameters: ProposeCreateModelParams,
		execute: (deps, args) =>
			proposeCreateModel(deps, args as Static<typeof ProposeCreateModelParams>),
	},
	{
		name: "propose_diagram_creation",
		description:
			"Propose creating AND/OR updating diagram elements (nodes) and data flows (edges) from a description, pasted infrastructure-as-code/cloud JSON (Terraform, CloudFormation, AWS/GCP/Azure resource exports), or an image the user showed you. You (the agent) decide the element list and how they connect — x/y layout is computed automatically. Map cloud resource types to node types: compute/functions/APIs -> 'process', databases/queues/storage -> 'datastore', end users/external systems/third-party services -> 'external', network/security perimeters (VPC, subnet, trust zone) -> 'boundary'. Call this ONCE with the full element and flow list — do not call it once per element. RECONCILIATION: if get_diagram_context shows this diagram already has content (e.g. you're processing updated/re-supplied documentation for a system already partly or fully modeled), reuse an existing element's exact real id in `elements[].id` for anything the new documentation still describes — that UPDATES it in place instead of creating a duplicate; only use a brand-new id for something genuinely new. Never re-propose an unchanged element just to keep it — flows may reference an existing untouched element's real id directly without resending it. For anything the new documentation drops entirely, call propose_diagram_removal explicitly — removal is never inferred here. Only proposes; nothing is written until the user approves.",
		parameters: ProposeDiagramCreationParams,
		execute: (deps, args) =>
			proposeDiagramCreation(
				deps,
				args as Static<typeof ProposeDiagramCreationParams>,
			),
	},
	{
		name: "propose_create_linked_diagram",
		description:
			"Give an element on THIS diagram its own drill-down diagram modeling what's inside it — e.g. a 'Payment API' process that internally is a gateway + validation + tokenization + a token vault, each with its own threats. Use this when the input actually describes that internal architecture (sub-components, their own data flows) for a specific element, not for every element by default — a plain single-purpose service with no described internals doesn't need one. Same element/flow schema and RECONCILIATION rules as propose_diagram_creation. If `parent_element_id` is NOT yet linked to anything (check `linked_diagram` on get_diagram_context's elements), approval creates a brand-new diagram (named from diagram_name) and links it — nothing is written until approved. If it's ALREADY linked (e.g. re-run over updated documentation for the same sub-system), call get_linked_diagram_context FIRST to see that diagram's real element ids, then reconcile your elements/flows against them the same way you would against get_diagram_context — this updates the existing linked diagram instead of creating a second, orphaned one. A boundary element can never be the target — only process/datastore/external.",
		parameters: ProposeCreateLinkedDiagramParams,
		execute: (deps, args) =>
			proposeCreateLinkedDiagram(
				deps,
				args as Static<typeof ProposeCreateLinkedDiagramParams>,
			),
	},
	{
		name: "propose_custom_threat",
		description:
			"Suggest a NEW threat that is not in the knowledge base. Use this ONLY when you have identified a relevant, specific threat that the KB lacks. Set model_proposal_id when this custom threat belongs to a pending model creation (multi-framework). Set likelihood and impact the same way you would for propose_threats_batch — this is part of a complete risk assessment, not optional; add risk_comment only when the score needs a human-readable justification beyond `reasoning`.",
		parameters: ProposeCustomThreatParams,
		execute: (deps, args) =>
			proposeCustomThreat(
				deps,
				args as Static<typeof ProposeCustomThreatParams>,
			),
	},
	{
		name: "propose_custom_mitigation",
		description:
			"Suggest a NEW mitigation that is not in the knowledge base. Use this ONLY when you have identified a relevant mitigation the KB lacks. Set model_proposal_id when this custom mitigation belongs to a pending model creation (multi-framework).",
		parameters: ProposeCustomMitigationParams,
		execute: (deps, args) =>
			proposeCustomMitigation(
				deps,
				args as Static<typeof ProposeCustomMitigationParams>,
			),
	},
	{
		name: "propose_risk_update",
		description:
			"Update the risk score of an EXISTING threat already on the diagram. Use diagram_threat_id from get_existing_diagram_analysis. Set likelihood (1-5) and impact (1-5); severity and risk_score are computed automatically.",
		parameters: ProposeRiskUpdateParams,
		execute: (deps, args) =>
			proposeRiskUpdate(deps, args as Static<typeof ProposeRiskUpdateParams>),
	},
	{
		name: "propose_removal",
		description:
			"Propose removing an EXISTING threat or mitigation from the diagram. item_type must be 'threat' or 'mitigation'. diagram_item_id is the 'diagram_threat_id' or 'diagram_mitigation_id' from get_existing_diagram_analysis.",
		parameters: ProposeRemovalParams,
		execute: (deps, args) =>
			proposeRemoval(deps, args as Static<typeof ProposeRemovalParams>),
	},
	{
		name: "propose_diagram_removal",
		description:
			"Propose deleting EXISTING diagram element(s) — nodes (process/datastore/external/boundary) or the data flows touching them — because updated documentation no longer describes them. node_ids must be real ids from get_diagram_context (`elements[].id` or `trust_boundaries[].id`). Only call this when you have positively confirmed (by reading the current diagram via get_diagram_context AND comparing against the new documentation) that the element is genuinely gone — never as a default for something merely unmentioned; the input describing a subset of the system is not evidence the rest was removed.",
		parameters: ProposeDiagramRemovalParams,
		execute: (deps, args) =>
			proposeDiagramRemoval(
				deps,
				args as Static<typeof ProposeDiagramRemovalParams>,
			),
	},
	{
		name: "propose_threats_batch",
		description:
			"Propose multiple threats in ONE call — mandatory for efficiency. Use this instead of calling propose_threat in a loop. Pass ALL threat proposals for the entire diagram at once. Set likelihood and impact on every item (see each field's own doc for the rubric) — a threat proposal without a risk assessment is incomplete, not a lighter-weight default. Add risk_comment on an item only when its score needs a human-readable justification beyond `reasoning`.",
		parameters: ProposeThreatsBatchParams,
		execute: (deps, args) =>
			proposeThreatsBatch(
				deps,
				args as Static<typeof ProposeThreatsBatchParams>,
			),
	},
	{
		name: "propose_mitigations_batch",
		description:
			"Propose multiple mitigations in ONE call — mandatory for efficiency. Use this instead of calling propose_mitigation in a loop. Pass ALL mitigation proposals for the entire diagram at once.",
		parameters: ProposeMitigationsBatchParams,
		execute: (deps, args) =>
			proposeMitigationsBatch(
				deps,
				args as Static<typeof ProposeMitigationsBatchParams>,
			),
	},
	{
		name: "get_models_for_diagram",
		description:
			"Get all threat models for this diagram with their framework names. Call this BEFORE any analysis to verify you are saving to the correct model.",
		parameters: NO_PARAMS,
		execute: (deps) => getModelsForDiagram(deps),
	},
	{
		name: "switch_model_context",
		description:
			"Switch the active model context so subsequent proposals target a different model. Call this when the requested framework does not match the currently active model.",
		parameters: SwitchModelContextParams,
		execute: (deps, args) =>
			switchModelContext(deps, args as Static<typeof SwitchModelContextParams>),
	},
];
