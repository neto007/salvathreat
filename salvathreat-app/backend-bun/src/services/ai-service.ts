/** Port of `backend/app/services/ai_service.py`. */
import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";
import type { Prisma } from "@prisma/client";
import {
	AgentStepLimitError,
	isRateLimitError,
	runAgentTurn,
	ToolSchemaRejectedError,
} from "../ai/agent";
import type { LayoutOutputEdge } from "../ai/diagram-layout";
import { resolveRuntimeAndModel } from "../ai/pi-runtime";
import { systemPromptForLocale } from "../ai/system-prompt";
import type { Proposal, ToolDeps } from "../ai/tools";
import { TOOLS } from "../ai/tools";
import { prisma } from "../database";
import { createVersion } from "./version";

/**
 * Resolves each edge's AI-proposed `dataAssetNames` (see `data_asset_names`
 * on `propose_diagram_creation`) against the shared `data_assets` catalog —
 * matched by name (case-insensitive) if it already exists, created new
 * (seeded with the union of that name's own flows' `dataTags`) if not. Runs
 * only at proposal-APPROVAL time, same as every other AI mutation in this
 * file — a pending proposal never touches the catalog.
 */
async function resolveDataAssetNames(
	edges: LayoutOutputEdge[],
	userId: number,
): Promise<LayoutOutputEdge[]> {
	const tagsByName = new Map<string, Set<string>>();
	for (const e of edges) {
		const data = e.data as { dataAssetNames?: string[]; dataTags?: string[] };
		for (const rawName of data.dataAssetNames ?? []) {
			const name = rawName.trim();
			if (!name) continue;
			const set = tagsByName.get(name) ?? new Set<string>();
			for (const tag of data.dataTags ?? []) set.add(tag);
			tagsByName.set(name, set);
		}
	}
	if (tagsByName.size === 0) return edges;

	const nameToId = new Map<string, number>();
	for (const [name, tagSet] of tagsByName) {
		const existing = await prisma.data_assets.findFirst({
			where: { name: { equals: name, mode: "insensitive" } },
		});
		if (existing) {
			nameToId.set(name, existing.id);
			continue;
		}
		const created = await prisma.data_assets.create({
			data: { name, tags: [...tagSet], created_by: userId },
		});
		nameToId.set(name, created.id);
	}

	return edges.map((e) => {
		const data = e.data as { dataAssetNames?: string[]; [k: string]: unknown };
		if (!data.dataAssetNames?.length) return e;
		const ids = data.dataAssetNames
			.map((n) => nameToId.get(n.trim()))
			.filter((id): id is number => id !== undefined);
		const { dataAssetNames: _drop, ...rest } = data;
		return { ...e, data: { ...rest, ...(ids.length > 0 && { dataAssetIds: ids }) } };
	});
}

export async function getActiveConfig() {
	return prisma.ai_configs.findFirst({ where: { is_active: true } });
}

function buildMessageHistory(
	messages: { role: string; content: string }[],
): Message[] {
	const history: Message[] = [];
	for (const msg of messages) {
		if (msg.role === "user")
			history.push({
				role: "user",
				content: msg.content,
				timestamp: Date.now(),
			});
		else if (msg.role === "assistant") {
			history.push({
				role: "assistant",
				content: [{ type: "text", text: msg.content }],
				api: "openai-completions",
				provider: "salvathreat-openai-compatible",
				model: "",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: Date.now(),
			});
		}
	}
	return history;
}

function sse(payload: Record<string, unknown>): string {
	return `data: ${JSON.stringify(payload)}\n\n`;
}

export interface ImageAttachment {
	data: string; // base64, no data: URI prefix
	mimeType: string;
}

/** Thrown when the user attaches an image but the active model can't accept one — surfaced as a clear SSE error, never silently dropped. */
export class UnsupportedImageInputError extends Error {}

/**
 * Stream the AI response as SSE event strings, matching
 * `ai_service.py::stream_chat`'s wire contract exactly:
 *   data: {"delta": "text chunk"}\n\n
 *   data: {"done": true, "message": {...}}\n\n
 *   data: {"error": "message"}\n\n
 *
 * Like the Python source, this is NOT real token streaming — `runAgentTurn`
 * resolves the full response first (tool calls included), then the text is
 * re-chunked into fake deltas so the client's cursor still animates. Tool
 * "thinking" events ARE emitted live, as each tool actually executes.
 */
export async function* streamChat(
	conversation: { id: number; diagram_id: number; title: string | null },
	userMessage: string,
	activeModelId: number | null,
	frameworkId: number | null,
	locale = "en",
	images: ImageAttachment[] = [],
): AsyncGenerator<string, void, unknown> {
	const systemPrompt = systemPromptForLocale(locale);
	const config = await getActiveConfig();
	if (!config) {
		yield sse({
			error:
				"AI is not configured. Ask an admin to set up the AI provider in Settings.",
		});
		return;
	}

	const userMsg = await prisma.ai_messages.create({
		data: {
			conversation_id: conversation.id,
			role: "user",
			content: userMessage,
			image_attachments: images.length
				? (images as unknown as Prisma.InputJsonValue)
				: undefined,
		},
	});

	// Content sent to the model THIS turn only — images are never replayed into
	// future turns' history (buildMessageHistory only ever reads `.content`),
	// keeping context size bounded across a long conversation.
	const turnContent: string | (TextContent | ImageContent)[] = images.length
		? [
				{ type: "text", text: userMessage },
				...images.map(
					(img): ImageContent => ({
						type: "image",
						data: img.data,
						mimeType: img.mimeType,
					}),
				),
			]
		: userMessage;

	if (!conversation.title) {
		await prisma.ai_conversations.update({
			where: { id: conversation.id },
			data: { title: userMessage.slice(0, 80) },
		});
	}

	const historyRows = await prisma.ai_messages.findMany({
		where: { conversation_id: conversation.id, id: { lt: userMsg.id } },
		orderBy: { id: "asc" },
	});
	const history = buildMessageHistory(historyRows);

	yield ": heartbeat\n\n";

	const events: Record<string, unknown>[] = [];
	const deps: ToolDeps = {
		diagramId: conversation.diagram_id,
		conversationId: conversation.id,
		modelId: activeModelId,
		frameworkId,
		proposals: [],
		pendingModelProposalId: null,
		emit: (message: string) => events.push({ thinking: message }),
	};

	const maxAttempts = 3;
	let lastErr: unknown;
	let toolsDisabled = false;
	let toolsFallbackUsed = false;
	let fullText = "";
	let proposals: Proposal[] = [];
	let inputTokens = 0;
	let outputTokens = 0;
	let succeeded = false;

	for (let attempt = 1; attempt <= maxAttempts && !succeeded; attempt++) {
		events.length = 0;
		deps.proposals = [];
		deps.modelId = activeModelId;
		deps.frameworkId = frameworkId;
		deps.pendingModelProposalId = null;

		try {
			const { runtime, model } = await resolveRuntimeAndModel({
				provider: config.provider,
				model_name: config.model_name,
				api_key_encrypted: config.api_key_encrypted,
				base_url: config.base_url,
				max_tokens: config.max_tokens,
			});

			if (images.length > 0 && !model.input.includes("image")) {
				throw new UnsupportedImageInputError(
					`The active model (${config.model_name}) doesn't support image input. Switch to a vision-capable provider (OpenAI, Anthropic) or describe the image in text instead.`,
				);
			}

			const tools = toolsDisabled ? [] : TOOLS;
			const turnPromise = runAgentTurn(
				runtime,
				model,
				systemPrompt,
				tools,
				history,
				turnContent,
				deps,
				(evt) => {
					events.push({ tool_call: evt.toolName });
				},
			);

			// A full analysis can chain many sequential tool-calling round-trips
			// against the model (STEP -1..5 in the system prompt) — on a slow
			// local model this single `await` can go silent for minutes. Bun's
			// idleTimeout (and plenty of intermediate network hops) kill a
			// connection with no bytes sent for that long, which is exactly the
			// "network error" a user sees mid-analysis. Race the real result
			// against a periodic timer so a heartbeat keeps going out every 15s
			// for as long as the turn is still running, without changing when
			// the turn itself actually resolves or how its errors propagate.
			const HEARTBEAT_INTERVAL_MS = 15_000;
			let result: Awaited<typeof turnPromise>;
			while (true) {
				const outcome = await Promise.race([
					turnPromise.then((r) => ({ done: true as const, r })),
					new Promise<{ done: false }>((resolve) =>
						setTimeout(() => resolve({ done: false }), HEARTBEAT_INTERVAL_MS),
					),
				]);
				if (outcome.done) {
					result = outcome.r;
					break;
				}
				yield ": heartbeat\n\n";
			}

			// Emit accumulated tool "thinking" events as they would have arrived live —
			// in this synchronous-per-turn implementation they're all known by now,
			// but still emitted as individual SSE events, same shape as Python's queue.
			for (const evt of events) yield sse(evt);

			fullText = result.finalText;
			proposals = result.proposals;
			inputTokens = result.inputTokens;
			outputTokens = result.outputTokens;
			succeeded = true;
		} catch (err) {
			lastErr = err;
			if (isRateLimitError(err) && attempt < maxAttempts) {
				const waitMs = 2000;
				await new Promise((r) => setTimeout(r, waitMs));
				continue;
			}
			if (err instanceof ToolSchemaRejectedError && !toolsFallbackUsed) {
				toolsFallbackUsed = true;
				toolsDisabled = true;
				continue;
			}
			break;
		}
	}

	if (!succeeded) {
		if (lastErr instanceof UnsupportedImageInputError) {
			yield sse({ error: lastErr.message });
		} else if (lastErr instanceof AgentStepLimitError) {
			yield sse({
				error:
					"AI request timed out. The analysis may be too large — try asking for a specific element or flow.",
			});
		} else if (isRateLimitError(lastErr)) {
			yield sse({
				error:
					"AI provider is temporarily rate-limited. Please retry in a few seconds.",
			});
		} else {
			yield sse({ error: "AI request failed. Please try again later." });
		}
		return;
	}

	if (toolsDisabled) {
		fullText =
			"_Note: this AI provider doesn't support SalvaThreat's tool-based analysis " +
			"(Azure/LiteLLM gateways sometimes reject tool schemas), so this reply is " +
			"conversational only. Ask your admin to check provider compatibility._\n\n" +
			fullText;
	}

	const CHUNK = 80;
	for (let i = 0; i < fullText.length; i += CHUNK) {
		yield sse({ delta: fullText.slice(i, i + CHUNK) });
	}

	const assistantMsg = await prisma.ai_messages.create({
		data: {
			conversation_id: conversation.id,
			role: "assistant",
			content: fullText,
			proposals: proposals.length
				? (proposals as unknown as object)
				: undefined,
			input_tokens: inputTokens || null,
			output_tokens: outputTokens || null,
			token_count:
				inputTokens || outputTokens ? inputTokens + outputTokens : null,
			ai_model_name: config.model_name,
			ai_provider: config.provider,
		},
	});

	yield sse({
		done: true,
		message: {
			id: assistantMsg.id,
			role: "assistant",
			content: fullText,
			proposals: proposals.length ? proposals : null,
			created_at: assistantMsg.created_at?.toISOString(),
		},
	});
}

// ── Proposal approval ──────────────────────────────────────────────────────

export class ProposalError extends Error {}

const MODEL_BEARING_TYPES = new Set([
	"threat",
	"mitigation",
	"suggest_kb_threat",
	"suggest_kb_mitigation",
]);

export async function approveProposal(
	message: { id: number; proposals: unknown },
	proposalId: string,
	diagramId: number,
	userId: number,
): Promise<Record<string, unknown>> {
	const proposals = (message.proposals ?? []) as unknown as Proposal[];
	const proposal = proposals.find((p) => p.id === proposalId);
	if (!proposal)
		throw new ProposalError(
			`Proposal ${proposalId} not found in message ${message.id}`,
		);
	if (proposal.status !== "pending")
		throw new ProposalError(
			`Proposal ${proposalId} is already ${proposal.status}`,
		);

	const diagram = await prisma.diagrams.findUnique({
		where: { id: diagramId },
	});
	if (!diagram) throw new ProposalError("Diagram not found");

	let result: Record<string, unknown> = {};

	if (proposal.type === "create_model") {
		const frameworkId = proposal.framework_id as number;
		let newModel = await prisma.models.findFirst({
			where: { diagram_id: diagramId, framework_id: frameworkId },
		});
		if (!newModel) {
			newModel = await prisma.models.create({
				data: {
					diagram_id: diagramId,
					framework_id: frameworkId,
					name: proposal.name ?? "Untitled model",
					status: "in_progress",
					created_by: userId,
				},
			});
		}
		const framework = await prisma.frameworks.findUnique({
			where: { id: frameworkId },
		});

		const otherPendingModels = proposals.filter(
			(p) =>
				p.type === "create_model" &&
				p.status === "pending" &&
				p.id !== proposalId,
		);
		const allowOrphanPatch = otherPendingModels.length === 0;

		const patched = proposals.map((p) => {
			if (p.id === proposalId) return { ...p, status: "approved" as const };
			if (MODEL_BEARING_TYPES.has(p.type)) {
				if (p.pending_model_proposal_id === proposalId)
					return { ...p, model_id: newModel.id, framework_id: frameworkId };
				if (
					p.model_id == null &&
					p.pending_model_proposal_id == null &&
					allowOrphanPatch
				)
					return { ...p, model_id: newModel.id };
			}
			return p;
		});
		await prisma.ai_messages.update({
			where: { id: message.id },
			data: { proposals: patched as unknown as object },
		});

		return {
			type: "create_model",
			id: newModel.id,
			framework_id: frameworkId,
			framework_name: framework?.name ?? "Unknown",
			name: newModel.name,
		};
	}

	if (proposal.type === "create_diagram") {
		const currentData = (diagram.diagram_data ?? {}) as {
			nodes?: unknown[];
			edges?: unknown[];
		};
		const resolvedEdges = await resolveDataAssetNames(
			proposal.diagram_edges ?? [],
			userId,
		);
		const mergedData = {
			...currentData,
			nodes: [...(currentData.nodes ?? []), ...(proposal.diagram_nodes ?? [])],
			edges: [...(currentData.edges ?? []), ...resolvedEdges],
		};

		if (diagram.auto_version) {
			try {
				await createVersion(diagramId, "AI: diagram elements added", userId);
			} catch (e) {
				console.error("Failed to create version before AI diagram write", e);
			}
		}

		await prisma.diagrams.update({
			where: { id: diagramId },
			data: { diagram_data: mergedData as Prisma.InputJsonValue },
		});

		result = {
			type: "create_diagram",
			node_count: proposal.diagram_nodes?.length ?? 0,
			edge_count: proposal.diagram_edges?.length ?? 0,
		};
		const patched = proposals.map((p) =>
			p.id === proposalId ? { ...p, status: "approved" as const } : p,
		);
		await prisma.ai_messages.update({
			where: { id: message.id },
			data: { proposals: patched as unknown as object },
		});
		return result;
	}

	if (proposal.type === "update_risk") {
		const dt = await prisma.diagram_threats.findFirst({
			where: { id: proposal.diagram_threat_id, diagram_id: diagramId },
		});
		if (!dt) throw new ProposalError("DiagramThreat not found");
		const updated = await prisma.diagram_threats.update({
			where: { id: dt.id },
			data: {
				likelihood: proposal.likelihood,
				impact: proposal.impact,
				risk_score: proposal.risk_score,
				severity: proposal.severity,
			},
		});
		result = {
			type: "update_risk",
			id: updated.id,
			likelihood: updated.likelihood,
			impact: updated.impact,
			risk_score: updated.risk_score,
			severity: updated.severity,
		};
	} else if (proposal.type === "remove_threat") {
		const row = await prisma.diagram_threats.findFirst({
			where: { id: proposal.diagram_item_id, diagram_id: diagramId },
		});
		if (row) await prisma.diagram_threats.delete({ where: { id: row.id } });
		result = {
			type: "remove_threat",
			diagram_item_id: proposal.diagram_item_id,
		};
	} else if (proposal.type === "remove_mitigation") {
		const row = await prisma.diagram_mitigations.findFirst({
			where: { id: proposal.diagram_item_id, diagram_id: diagramId },
		});
		if (row) await prisma.diagram_mitigations.delete({ where: { id: row.id } });
		result = {
			type: "remove_mitigation",
			diagram_item_id: proposal.diagram_item_id,
		};
	} else if (proposal.type === "suggest_kb_threat") {
		const newThreat = await prisma.threats.create({
			data: {
				framework_id: proposal.framework_id as number,
				name: proposal.name ?? "",
				description: proposal.description ?? "",
				category: proposal.category,
				is_custom: true,
			},
		});
		const dt = await prisma.diagram_threats.create({
			data: {
				diagram_id: diagramId,
				model_id: proposal.model_id as number,
				threat_id: newThreat.id,
				element_id: proposal.element_id,
				element_type: proposal.element_type || "node",
				status: "identified",
				likelihood: proposal.likelihood,
				impact: proposal.impact,
				risk_score: proposal.risk_score,
				severity: proposal.severity,
			},
		});
		result = {
			type: "suggest_kb_threat",
			id: dt.id,
			threat_id: newThreat.id,
			kb_created: true,
			element_id: proposal.element_id,
		};
	} else if (proposal.type === "suggest_kb_mitigation") {
		const newMit = await prisma.mitigations.create({
			data: {
				framework_id: proposal.framework_id as number,
				name: proposal.name ?? "",
				description: proposal.description ?? "",
				category: proposal.category,
				is_custom: true,
			},
		});
		let diagramThreatId: number | null = null;
		if (proposal.linked_threat_kb_id && proposal.element_id) {
			const parentDt = await prisma.diagram_threats.findFirst({
				where: {
					diagram_id: diagramId,
					element_id: proposal.element_id,
					threat_id: proposal.linked_threat_kb_id,
				},
			});
			diagramThreatId = parentDt?.id ?? null;
		}
		const dm = await prisma.diagram_mitigations.create({
			data: {
				diagram_id: diagramId,
				model_id: proposal.model_id as number,
				mitigation_id: newMit.id,
				element_id: proposal.element_id,
				element_type: proposal.element_type || "node",
				threat_id: diagramThreatId,
				status: "proposed",
			},
		});
		result = {
			type: "suggest_kb_mitigation",
			id: dm.id,
			mitigation_id: newMit.id,
			kb_created: true,
			element_id: proposal.element_id,
		};
	} else if (proposal.type === "threat") {
		const dt = await prisma.diagram_threats.create({
			data: {
				diagram_id: diagramId,
				model_id: proposal.model_id as number,
				threat_id: proposal.threat_id as number,
				element_id: proposal.element_id,
				element_type: proposal.element_type || "node",
				status: "identified",
				likelihood: proposal.likelihood,
				impact: proposal.impact,
				risk_score: proposal.risk_score,
				severity: proposal.severity,
			},
		});
		result = {
			type: "threat",
			id: dt.id,
			threat_id: proposal.threat_id,
			element_id: proposal.element_id,
		};
	} else {
		// mitigation
		let diagramThreatId: number | null = null;
		if (proposal.linked_threat_kb_id && proposal.element_id) {
			const parentDt = await prisma.diagram_threats.findFirst({
				where: {
					diagram_id: diagramId,
					element_id: proposal.element_id,
					threat_id: proposal.linked_threat_kb_id,
				},
			});
			diagramThreatId = parentDt?.id ?? null;
		}
		const dm = await prisma.diagram_mitigations.create({
			data: {
				diagram_id: diagramId,
				model_id: proposal.model_id as number,
				mitigation_id: proposal.mitigation_id as number,
				element_id: proposal.element_id,
				element_type: proposal.element_type || "node",
				threat_id: diagramThreatId,
				status: "proposed",
			},
		});
		result = {
			type: "mitigation",
			id: dm.id,
			mitigation_id: proposal.mitigation_id,
			element_id: proposal.element_id,
		};
	}

	const updatedProposals = proposals.map((p) =>
		p.id === proposalId ? { ...p, status: "approved" as const } : p,
	);
	await prisma.ai_messages.update({
		where: { id: message.id },
		data: { proposals: updatedProposals as unknown as object },
	});

	return result;
}

export async function dismissProposal(
	message: { id: number; proposals: unknown },
	proposalId: string,
): Promise<void> {
	const proposals = (message.proposals ?? []) as unknown as Proposal[];
	const proposal = proposals.find((p) => p.id === proposalId);
	if (!proposal) throw new ProposalError(`Proposal ${proposalId} not found`);
	const updated = proposals.map((p) =>
		p.id === proposalId ? { ...p, status: "dismissed" as const } : p,
	);
	await prisma.ai_messages.update({
		where: { id: message.id },
		data: { proposals: updated as unknown as object },
	});
}

export async function approveAllProposals(
	conversationId: number,
	diagramId: number,
	userId: number,
): Promise<Record<string, unknown>> {
	const messages = await prisma.ai_messages.findMany({
		where: { conversation_id: conversationId },
	});

	let createdThreats = 0;
	let createdMitigations = 0;
	const createdModels: Record<string, unknown>[] = [];
	const errors: string[] = [];
	const proposalToModel = new Map<string, number>();

	for (const message of messages) {
		const proposals = (message.proposals ?? []) as unknown as Proposal[];
		for (const proposal of proposals) {
			if (proposal.type === "create_model" && proposal.status === "pending") {
				try {
					const result = await approveProposal(
						message,
						proposal.id,
						diagramId,
						userId,
					);
					if (result.type === "create_model") {
						proposalToModel.set(proposal.id, result.id as number);
						createdModels.push(result);
					}
				} catch {
					errors.push(`${proposal.id}: model creation failed`);
				}
			}
		}
	}

	for (const message of messages) {
		const proposals = (message.proposals ?? []) as unknown as Proposal[];
		for (const proposal of proposals) {
			if (
				proposal.type === "create_model" &&
				proposal.status === "approved" &&
				!proposalToModel.has(proposal.id) &&
				proposal.model_id
			) {
				proposalToModel.set(proposal.id, proposal.model_id);
			}
		}
	}

	const existingModels = await prisma.models.findMany({
		where: { diagram_id: diagramId },
	});
	const fallbackModelId =
		existingModels.length === 1 ? existingModels[0]!.id : null;

	for (const message of await prisma.ai_messages.findMany({
		where: { conversation_id: conversationId },
	})) {
		let proposals = (message.proposals ?? []) as unknown as Proposal[];
		const pending = proposals.filter(
			(p) => p.status === "pending" && p.type !== "create_model",
		);
		for (const proposal of pending) {
			if (MODEL_BEARING_TYPES.has(proposal.type) && proposal.model_id == null) {
				const resolved =
					proposalToModel.get(proposal.pending_model_proposal_id ?? "") ??
					(proposalToModel.size <= 1 ? fallbackModelId : null);
				if (resolved) {
					proposals = proposals.map((p) =>
						p.id === proposal.id ? { ...p, model_id: resolved } : p,
					);
					await prisma.ai_messages.update({
						where: { id: message.id },
						data: { proposals: proposals as unknown as object },
					});
				}
			}

			const current = proposals.find((p) => p.id === proposal.id)!;
			try {
				const result = await approveProposal(
					{ id: message.id, proposals },
					current.id,
					diagramId,
					userId,
				);
				const t = result.type;
				if (t === "threat" || t === "suggest_kb_threat") createdThreats += 1;
				else if (t === "mitigation" || t === "suggest_kb_mitigation")
					createdMitigations += 1;
			} catch (err) {
				errors.push(
					err instanceof ProposalError
						? `${proposal.id}: invalid proposal data`
						: `${proposal.id}: approval failed`,
				);
			}
		}
	}

	return {
		created_threats: createdThreats,
		created_mitigations: createdMitigations,
		created_models: createdModels,
		errors,
	};
}

// ── DrawIO element classification ──────────────────────────────────────────

const VALID_ELEMENT_TYPES = new Set([
	"process",
	"datastore",
	"external",
	"boundary",
]);

export async function classifyDiagramElements(
	elements: { id: string; label: string; style?: string }[],
): Promise<{ id: string; suggested_type: string; reasoning: string }[]> {
	const config = await getActiveConfig();
	if (!config) throw new ProposalError("AI is not configured.");

	const prompt =
		"You are a Data Flow Diagram (DFD) expert.\n" +
		"Classify each element below into exactly one of these DFD types:\n" +
		"  - process    : service, API, application, function, AI/ML model, microservice, component\n" +
		"  - datastore  : database, cache, file store, queue, storage, log, bucket\n" +
		"  - external   : user, admin, browser, client, external system, third-party service\n" +
		"  - boundary   : trust zone, security boundary, network zone, DMZ, VPC, subnet, region\n\n" +
		"Each element includes `style`: the raw draw.io / mxGraph style string. Use it with the label:\n" +
		"  - swimlane, dashed trust-zone / container, empty-group boundaries → boundary when they wrap or scope an area\n" +
		"  - cylinder, database/cylinder3, stored data shapes → datastore when style matches\n" +
		"  - ellipse, BPMN task, many cloud compute icons in style → process when the shape indicates compute\n" +
		"  - If style and label disagree, prefer a clear draw.io shape in `style` so the on-canvas look matches the type.\n\n" +
		"Respond ONLY with a valid JSON array — no markdown, no code fences, no extra text.\n" +
		'Format (two fields only, no other keys): [{"id": "EXACT_ID", "type": "process"}]\n\n' +
		"Elements to classify:\n" +
		JSON.stringify(
			elements.map((e) => ({ id: e.id, label: e.label, style: e.style ?? "" })),
		);

	const { runtime, model } = await resolveRuntimeAndModel({
		provider: config.provider,
		model_name: config.model_name,
		api_key_encrypted: config.api_key_encrypted,
		base_url: config.base_url,
		max_tokens: 2048,
	});

	const result = await runtime.completeSimple(model, {
		messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
	});
	const responseText = result.content
		.filter((b): b is { type: "text"; text: string } => b.type === "text")
		.map((b) => b.text)
		.join("");

	let clean = responseText
		.replace(/```(?:json)?\s*/g, "")
		.trim()
		.replace(/`+$/, "")
		.trim();
	const arrMatch = clean.match(/\[[\s\S]*\]/);
	if (arrMatch) clean = arrMatch[0];

	try {
		const parsed = JSON.parse(clean) as {
			id?: string;
			type?: string;
			suggested_type?: string;
		}[];
		return parsed.map((item) => {
			const t = item.type ?? item.suggested_type ?? "process";
			return {
				id: item.id ?? "",
				suggested_type: VALID_ELEMENT_TYPES.has(t) ? t : "process",
				reasoning: "",
			};
		});
	} catch {
		const result2: { id: string; suggested_type: string; reasoning: string }[] =
			[];
		const re = /"id"\s*:\s*"([^"]+)"[^}]{0,200}?"type"\s*:\s*"([^"]+)"/g;
		for (const m of clean.matchAll(re)) {
			const [, id, type] = m;
			result2.push({
				id: id!,
				suggested_type: VALID_ELEMENT_TYPES.has(type!) ? type! : "process",
				reasoning: "",
			});
		}
		if (result2.length) return result2;
		return elements.map((e) => ({
			id: e.id,
			suggested_type: "process",
			reasoning: "",
		}));
	}
}
