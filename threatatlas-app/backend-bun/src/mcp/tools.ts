/**
 * Port of `backend/app/mcp/tools.py` — ThreatAtlas MCP tools, v1 read/write
 * surface for AI coding assistants.
 *
 * Python calls each REST router's handler function directly in-process,
 * passing the (user, db) resolved for the MCP request in place of FastAPI's
 * `Depends()` markers — so every tool call runs through the exact same RBAC
 * checks, validation, and audit logging as the REST API, attributed to the
 * token's owning user.
 *
 * Hono's router handlers are `(c: Context) => ...` closures tied to a
 * request context, not standalone callables — there's no equivalent
 * "function to call directly" the way Python has. Instead, each tool here
 * makes a real in-process call through the already-mounted Hono `app`
 * (`app.request()`, no network hop) carrying a short-lived internal JWT
 * minted for the MCP actor's user id. That JWT is the same `createAccessToken`
 * every other login path uses, so it is authenticated by the exact same
 * `requireAuth` middleware, and the request runs through the exact same
 * router code, RBAC, and audit logging as a normal REST call — the same
 * guarantee Python's direct function calls provide, achieved the way Hono's
 * request-scoped handlers allow for.
 */
import { createAccessToken } from "../auth/jwt";
import { app } from "../main";

class McpToolError extends Error {}

async function restCall<T = unknown>(
	userId: number,
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	const token = await createAccessToken({ sub: String(userId) });
	const res = await app.request(path, {
		method,
		headers: {
			Authorization: `Bearer ${token}`,
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
		},
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	if (res.status === 204) return undefined as T;
	const payload = await res.json().catch(() => null);
	if (!res.ok) {
		const detail =
			payload && typeof payload === "object" && "detail" in payload
				? (payload as { detail: unknown }).detail
				: res.statusText;
		throw new McpToolError(
			`${res.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`,
		);
	}
	return payload as T;
}

function query(
	params: Record<string, string | number | boolean | undefined | null>,
): string {
	const usp = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) {
		if (v !== undefined && v !== null) usp.set(k, String(v));
	}
	const qs = usp.toString();
	return qs ? `?${qs}` : "";
}

/** Drop undefined keys so a PATCH-style call only sends fields the caller actually passed (mirrors Python's `_partial`/`exclude_unset`). */
function partial<T extends Record<string, unknown>>(obj: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(obj).filter(([, v]) => v !== undefined),
	) as Partial<T>;
}

export interface McpToolDef {
	name: string;
	description: string;
	inputSchema: Record<string, import("zod").ZodTypeAny>;
	execute: (userId: number, args: Record<string, unknown>) => Promise<unknown>;
}

import { z } from "zod";

export const MCP_TOOLS: McpToolDef[] = [
	// ── Products ──────────────────────────────────────────────────────────
	{
		name: "list_products",
		description: "List products visible to the authenticated user",
		inputSchema: {},
		execute: (userId) => restCall(userId, "GET", "/api/products"),
	},
	{
		name: "get_product",
		description: "Get a single product by ID",
		inputSchema: { product_id: z.number().int() },
		execute: (userId, { product_id }) =>
			restCall(userId, "GET", `/api/products/${product_id}`),
	},
	{
		name: "create_product",
		description:
			"Create a new product to hold diagrams and threat models. `status` is one of design/development/testing/deployment/production.",
		inputSchema: {
			name: z.string(),
			description: z.string().optional(),
			is_public: z.boolean().optional().default(false),
			status: z.string().optional(),
			repository_url: z.string().optional(),
			confluence_url: z.string().optional(),
			application_url: z.string().optional(),
			business_area: z.string().optional(),
			owner_name: z.string().optional(),
			owner_email: z.string().optional(),
			jira_project_key: z.string().optional(),
			reviewer: z.string().optional(),
			contributors: z.string().optional(),
		},
		execute: (userId, args) => restCall(userId, "POST", "/api/products", args),
	},
	{
		name: "update_product",
		description:
			"Update a product's metadata. Only the fields you pass are changed.",
		inputSchema: {
			product_id: z.number().int(),
			name: z.string().optional(),
			description: z.string().optional(),
			is_public: z.boolean().optional(),
			status: z.string().optional(),
			repository_url: z.string().optional(),
			confluence_url: z.string().optional(),
			application_url: z.string().optional(),
			business_area: z.string().optional(),
			owner_name: z.string().optional(),
			owner_email: z.string().optional(),
			jira_project_key: z.string().optional(),
			reviewer: z.string().optional(),
			contributors: z.string().optional(),
		},
		execute: (userId, { product_id, ...rest }) =>
			restCall(userId, "PUT", `/api/products/${product_id}`, partial(rest)),
	},
	{
		name: "delete_product",
		description:
			"Delete a product. Only the product owner or an admin can do this — collaborators cannot, even with owner-level collaborator access.",
		inputSchema: { product_id: z.number().int() },
		execute: (userId, { product_id }) =>
			restCall(userId, "DELETE", `/api/products/${product_id}`),
	},

	// ── Diagrams ──────────────────────────────────────────────────────────
	{
		name: "list_diagrams",
		description: "List diagrams, optionally filtered by product_id",
		inputSchema: { product_id: z.number().int().optional() },
		execute: (userId, { product_id }) =>
			restCall(
				userId,
				"GET",
				`/api/diagrams${query({ product_id: product_id as number | undefined })}`,
			),
	},
	{
		name: "get_diagram",
		description:
			"Get a single diagram by ID, including its full diagram_data (nodes/edges)",
		inputSchema: { diagram_id: z.number().int() },
		execute: (userId, { diagram_id }) =>
			restCall(userId, "GET", `/api/diagrams/${diagram_id}`),
	},
	{
		name: "create_diagram",
		description:
			"Create a new diagram for a product. `diagram_data` is the ReactFlow graph — a dict with `nodes` and `edges` lists — so an assistant can draw a diagram by generating this JSON directly. Pass it now or fill it in later via update_diagram.",
		inputSchema: {
			product_id: z.number().int(),
			name: z.string(),
			description: z.string().optional(),
			diagram_data: z.record(z.string(), z.unknown()).optional(),
		},
		execute: (userId, args) => restCall(userId, "POST", "/api/diagrams", args),
	},
	{
		name: "update_diagram",
		description:
			'Update a diagram, including replacing its full diagram_data (nodes/edges). This is the core "draw via AI" tool: compute the complete ReactFlow graph you want and pass it as `diagram_data` to redraw the diagram. Passing `version_comment` snapshots a version even if auto-versioning is off.',
		inputSchema: {
			diagram_id: z.number().int(),
			name: z.string().optional(),
			description: z.string().optional(),
			diagram_data: z.record(z.string(), z.unknown()).optional(),
			version_comment: z.string().optional(),
		},
		execute: (userId, { diagram_id, ...rest }) =>
			restCall(userId, "PUT", `/api/diagrams/${diagram_id}`, partial(rest)),
	},
	{
		name: "delete_diagram",
		description: "Delete a diagram",
		inputSchema: { diagram_id: z.number().int() },
		execute: (userId, { diagram_id }) =>
			restCall(userId, "DELETE", `/api/diagrams/${diagram_id}`),
	},

	// ── Frameworks & models ──────────────────────────────────────────────
	{
		name: "list_frameworks",
		description:
			"List threat-modeling frameworks (e.g. STRIDE, LINDDUN) available to the user",
		inputSchema: {},
		execute: (userId) => restCall(userId, "GET", "/api/frameworks"),
	},
	{
		name: "list_diagram_models",
		description:
			"List the threat-modeling models (framework instances) attached to a diagram",
		inputSchema: { diagram_id: z.number().int() },
		execute: (userId, { diagram_id }) =>
			restCall(userId, "GET", `/api/models/diagram/${diagram_id}`),
	},
	{
		name: "create_diagram_model",
		description:
			"Create a model binding a diagram to a threat-modeling framework. Required before identifying threats or mitigations on a diagram: threats and mitigations attach to a model_id, and the model determines which framework's threat/mitigation catalog is valid for that diagram.",
		inputSchema: {
			diagram_id: z.number().int(),
			framework_id: z.number().int(),
			name: z.string(),
			description: z.string().optional(),
		},
		execute: (userId, args) => restCall(userId, "POST", "/api/models", args),
	},

	// ── Threats ──────────────────────────────────────────────────────────
	{
		name: "list_diagram_threats",
		description: "List threats identified on a diagram",
		inputSchema: { diagram_id: z.number().int() },
		execute: (userId, { diagram_id }) =>
			restCall(
				userId,
				"GET",
				`/api/diagram-threats${query({ diagram_id: diagram_id as number })}`,
			),
	},
	{
		name: "list_threats",
		description:
			"List threats in the knowledge base, optionally filtered by framework_id/is_custom",
		inputSchema: {
			framework_id: z.number().int().optional(),
			is_custom: z.boolean().optional(),
		},
		execute: (userId, args) =>
			restCall(
				userId,
				"GET",
				`/api/threats${query({
					framework_id: args.framework_id as number | undefined,
					is_custom: args.is_custom as boolean | undefined,
				})}`,
			),
	},
	{
		name: "create_custom_threat",
		description:
			"Create a custom threat in a framework's catalog, for when nothing in the knowledge base fits",
		inputSchema: {
			framework_id: z.number().int(),
			name: z.string(),
			description: z.string().optional(),
			category: z.string().optional(),
		},
		execute: (userId, args) => restCall(userId, "POST", "/api/threats", args),
	},
	{
		name: "identify_threat_on_diagram",
		description:
			"Identify a threat on a diagram element. `likelihood` and `impact` (1-5 each) drive automatic risk scoring — the response's `risk_score`/`severity` are computed server-side from them.",
		inputSchema: {
			diagram_id: z.number().int(),
			model_id: z.number().int(),
			threat_id: z.number().int(),
			element_id: z.string(),
			element_type: z.string(),
			likelihood: z.number().int().optional(),
			impact: z.number().int().optional(),
			status: z.string().optional().default("identified"),
			comments: z.string().optional(),
		},
		execute: (userId, args) =>
			restCall(userId, "POST", "/api/diagram-threats", args),
	},
	{
		name: "update_diagram_threat",
		description:
			"Update a diagram threat's status/comments, and/or (re)measure its risk. Setting `likelihood`/`impact` (1-5 each) recalculates `risk_score` and `severity` server-side. Acceptance/approval fields are intentionally not exposed here — accepting risk is a governance action for a human approver.",
		inputSchema: {
			diagram_threat_id: z.number().int(),
			status: z.string().optional(),
			comments: z.string().optional(),
			likelihood: z.number().int().optional(),
			impact: z.number().int().optional(),
		},
		execute: (userId, { diagram_threat_id, ...rest }) =>
			restCall(
				userId,
				"PUT",
				`/api/diagram-threats/${diagram_threat_id}`,
				partial(rest),
			),
	},
	{
		name: "delete_diagram_threat",
		description: "Remove a threat from a diagram element",
		inputSchema: { diagram_threat_id: z.number().int() },
		execute: (userId, { diagram_threat_id }) =>
			restCall(userId, "DELETE", `/api/diagram-threats/${diagram_threat_id}`),
	},

	// ── Mitigations ──────────────────────────────────────────────────────
	{
		name: "list_diagram_mitigations",
		description: "List mitigations attached to a diagram",
		inputSchema: { diagram_id: z.number().int() },
		execute: (userId, { diagram_id }) =>
			restCall(
				userId,
				"GET",
				`/api/diagram-mitigations${query({ diagram_id: diagram_id as number })}`,
			),
	},
	{
		name: "list_knowledge_base_mitigations",
		description:
			"List mitigations in the knowledge base, optionally filtered by framework_id",
		inputSchema: { framework_id: z.number().int().optional() },
		execute: (userId, { framework_id }) =>
			restCall(
				userId,
				"GET",
				`/api/mitigations${query({ framework_id: framework_id as number | undefined })}`,
			),
	},
	{
		name: "create_custom_mitigation",
		description:
			"Create a custom mitigation in a framework's catalog, for when nothing in the knowledge base fits",
		inputSchema: {
			framework_id: z.number().int(),
			name: z.string(),
			description: z.string().optional(),
			category: z.string().optional(),
		},
		execute: (userId, args) =>
			restCall(userId, "POST", "/api/mitigations", args),
	},
	{
		name: "add_mitigation_to_diagram",
		description:
			"Attach a mitigation to a diagram element (optionally tied to a specific threat)",
		inputSchema: {
			diagram_id: z.number().int(),
			model_id: z.number().int(),
			mitigation_id: z.number().int(),
			element_id: z.string(),
			element_type: z.string(),
			threat_id: z.number().int().optional(),
			status: z.string().optional().default("proposed"),
			comments: z.string().optional(),
		},
		execute: (userId, args) =>
			restCall(userId, "POST", "/api/diagram-mitigations", args),
	},
	{
		name: "update_diagram_mitigation_status",
		description: "Update a diagram mitigation's status and/or comments",
		inputSchema: {
			diagram_mitigation_id: z.number().int(),
			status: z.string().optional(),
			comments: z.string().optional(),
		},
		execute: (userId, { diagram_mitigation_id, ...rest }) =>
			restCall(
				userId,
				"PUT",
				`/api/diagram-mitigations/${diagram_mitigation_id}`,
				partial(rest),
			),
	},
	{
		name: "remove_mitigation_from_diagram",
		description: "Remove a mitigation from a diagram element",
		inputSchema: { diagram_mitigation_id: z.number().int() },
		execute: (userId, { diagram_mitigation_id }) =>
			restCall(
				userId,
				"DELETE",
				`/api/diagram-mitigations/${diagram_mitigation_id}`,
			),
	},

	// ── Component templates ──────────────────────────────────────────────
	{
		name: "list_component_templates",
		description:
			"List canonical DFD component templates (process, external entity, data store, trust boundary, ...) grouped by category, each pre-linked to knowledge-base threats/mitigations. Use apply_component_template to draw and identify threats/mitigations for one in a single step.",
		inputSchema: { framework_id: z.number().int().optional() },
		execute: (userId, { framework_id }) =>
			restCall(
				userId,
				"GET",
				`/api/component-templates${query({ framework_id: framework_id as number | undefined })}`,
			),
	},
	{
		name: "apply_component_template",
		description:
			"Attach a component template's knowledge-base threats and mitigations to one diagram element in a single atomic call — the fastest way to draw a diagram element and identify+mitigate its threats in one step. Idempotent: items already attached are silently skipped. Omit threat_ids/mitigation_ids to apply everything the template links for the model's framework. Note: threats attached this way don't yet have likelihood/impact set, so risk_score/severity are null until a follow-up update_diagram_threat call sets them.",
		inputSchema: {
			template_id: z.number().int(),
			diagram_id: z.number().int(),
			model_id: z.number().int(),
			element_id: z.string(),
			element_type: z.string().optional().default("node"),
			threat_ids: z.array(z.number().int()).optional(),
			mitigation_ids: z.array(z.number().int()).optional(),
		},
		execute: (userId, { template_id, ...rest }) =>
			restCall(
				userId,
				"POST",
				`/api/component-templates/${template_id}/apply`,
				rest,
			),
	},

	// ── Risk / search ────────────────────────────────────────────────────
	{
		name: "search_threatatlas",
		description:
			"Search across products, diagrams, threats, and mitigations by name",
		inputSchema: { q: z.string() },
		execute: (userId, { q }) =>
			restCall(
				userId,
				"GET",
				`/api/search${query({ q: q as string, limit: 20 })}`,
			),
	},
	{
		name: "get_product_security_status",
		description:
			"Measure a product's overall risk posture: severity breakdown and mitigation ratio across all its diagrams' threats, plus a pass/fail verdict against the given thresholds — the same check used to gate CI pipelines.",
		inputSchema: {
			product_id: z.number().int(),
			fail_on_critical: z.boolean().optional().default(false),
			fail_on_unmitigated_high: z.boolean().optional().default(false),
			min_mitigation_ratio: z.number().optional(),
		},
		execute: (userId, { product_id, ...rest }) =>
			restCall(
				userId,
				"GET",
				`/api/products/${product_id}/security-status${query(
					rest as Record<string, string | number | boolean | undefined>,
				)}`,
			),
	},
];
