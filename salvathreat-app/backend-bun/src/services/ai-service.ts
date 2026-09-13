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
import {
	effectiveGenerationLimits,
	GenerationAbortedError,
	GenerationQueueFullError,
	generationGate,
} from "../ai/generation-gate";
import { getModelInfo, resolveRuntimeAndModel } from "../ai/pi-runtime";
import { systemPromptForLocale } from "../ai/system-prompt";
import type { Proposal, ToolDeps } from "../ai/tools";
import { TOOLS } from "../ai/tools";
import { prisma } from "../database";
import { createVersion } from "./version";

/**
 * Resolves AI-proposed `dataAssetNames` (see `data_asset_names` on
 * `propose_diagram_creation`) against the shared `data_assets` catalog —
 * matched by name (case-insensitive) if it already exists, created new
 * (seeded with the union of that name's own flows' `dataTags`) if not. Runs
 * only at proposal-APPROVAL time, same as every other AI mutation in this
 * file — a pending proposal never touches the catalog. Operates on plain
 * `data` records so both brand-new edges (`LayoutOutputEdge[]`, via
 * `resolveDataAssetNames` below) and `diagram_edge_updates` patches (which
 * carry a bare `data` object, not a full edge) share one resolution path.
 */
async function resolveDataAssetNamesInRecords(
	records: Record<string, unknown>[],
	userId: number,
): Promise<Record<string, unknown>[]> {
	const tagsByName = new Map<string, Set<string>>();
	for (const data of records) {
		const dataAssetNames = data.dataAssetNames as string[] | undefined;
		const dataTags = data.dataTags as string[] | undefined;
		for (const rawName of dataAssetNames ?? []) {
			const name = rawName.trim();
			if (!name) continue;
			const set = tagsByName.get(name) ?? new Set<string>();
			for (const tag of dataTags ?? []) set.add(tag);
			tagsByName.set(name, set);
		}
	}
	if (tagsByName.size === 0) return records;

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

	return records.map((data) => {
		const dataAssetNames = data.dataAssetNames as string[] | undefined;
		if (!dataAssetNames?.length) return data;
		const ids = dataAssetNames
			.map((n) => nameToId.get(n.trim()))
			.filter((id): id is number => id !== undefined);
		const { dataAssetNames: _drop, ...rest } = data;
		return { ...rest, ...(ids.length > 0 && { dataAssetIds: ids }) };
	});
}

async function resolveDataAssetNames(
	edges: LayoutOutputEdge[],
	userId: number,
): Promise<LayoutOutputEdge[]> {
	const resolvedDatas = await resolveDataAssetNamesInRecords(
		edges.map((e) => e.data as Record<string, unknown>),
		userId,
	);
	return edges.map((e, i) => ({
		...e,
		data: resolvedDatas[i] as Record<string, unknown>,
	}));
}

interface DiagramMergeNode {
	id?: string;
	data?: Record<string, unknown>;
	width?: number;
	height?: number;
	position?: { x?: number; y?: number };
	[k: string]: unknown;
}
interface DiagramMergeEdge {
	source?: string;
	target?: string;
	label?: string;
	data?: Record<string, unknown>;
	[k: string]: unknown;
}
interface DiagramMergeData {
	nodes?: Record<string, unknown>[];
	edges?: Record<string, unknown>[];
}

/**
 * Merges a `create_diagram`/`create_linked_diagram` proposal's new/updated
 * content into a diagram's CURRENT `diagram_data` — reconciliation, not a
 * blind append: an existing node/edge a `diagram_node_updates`/
 * `diagram_edge_updates` patch targets is merged in place (position/other
 * fields left alone unless the patch says otherwise — `x`/`y` only ever
 * appear when the agent is actively moving an element into a different
 * existing boundary); everything else in `currentData` passes through
 * untouched. Shared by both proposal types since a linked diagram gets
 * exactly the same reconciliation treatment as the diagram it's linked
 * from — only WHICH diagram's current data it's merged against differs.
 */
async function mergeDiagramNodesAndEdges(
	currentData: DiagramMergeData,
	proposal: Proposal,
	userId: number,
): Promise<DiagramMergeData> {
	const currentNodes = (currentData.nodes ?? []) as DiagramMergeNode[];
	const currentEdges = (currentData.edges ?? []) as DiagramMergeEdge[];
	const resolvedNewEdges = await resolveDataAssetNames(
		proposal.diagram_edges ?? [],
		userId,
	);
	const nodeUpdateById = new Map(
		(proposal.diagram_node_updates ?? []).map((u) => [u.id, u]),
	);
	const mergedNodes = [
		...currentNodes.map((n) => {
			const patch = n.id ? nodeUpdateById.get(n.id) : undefined;
			if (!patch) return n;
			return {
				...n,
				data: { ...(n.data ?? {}), ...patch.data },
				...(patch.width !== undefined && { width: patch.width }),
				...(patch.height !== undefined && { height: patch.height }),
				...((patch.x !== undefined || patch.y !== undefined) && {
					position: {
						x: patch.x ?? n.position?.x ?? 0,
						y: patch.y ?? n.position?.y ?? 0,
					},
				}),
				// Sets the real React Flow parent-child link when this move
				// targets a boundary — `x`/`y` above are already relative to
				// that boundary's position, matching React Flow's contract
				// for a parented node.
				...(patch.parentId !== undefined && {
					parentId: patch.parentId,
					extent: "parent" as const,
				}),
			};
		}),
		...(proposal.diagram_nodes ?? []),
	];
	const edgeUpdateData = await resolveDataAssetNamesInRecords(
		(proposal.diagram_edge_updates ?? []).map((u) => u.data),
		userId,
	);
	const edgeUpdateByPair = new Map(
		(proposal.diagram_edge_updates ?? []).map((u, i) => [
			`${u.source}->${u.target}`,
			{ label: u.label, data: edgeUpdateData[i] as Record<string, unknown> },
		]),
	);
	const mergedEdges = [
		...currentEdges.map((e) => {
			const patch = edgeUpdateByPair.get(
				`${e.source ?? ""}->${e.target ?? ""}`,
			);
			if (!patch) return e;
			return {
				...e,
				...(patch.label !== undefined && { label: patch.label }),
				data: { ...(e.data ?? {}), ...patch.data },
			};
		}),
		...resolvedNewEdges,
	];
	return {
		...currentData,
		nodes: mergedNodes as Record<string, unknown>[],
		edges: mergedEdges as Record<string, unknown>[],
	};
}

export async function getActiveConfig() {
	return prisma.ai_configs.findFirst({ where: { is_active: true } });
}

/**
 * The active model's context window, for the chat UI's context-usage bar.
 * Every chat panel mount asks for this, so it's cached briefly per config
 * (keyed by id + updated_at, so switching or editing the config invalidates
 * it immediately) instead of re-discovering the model catalog on every
 * open — discovery is a real network round-trip to the provider, same cost
 * as `POST /ai-config/test`.
 */
const CONTEXT_WINDOW_CACHE_TTL_MS = 30_000;
let contextWindowCache: {
	key: string;
	expiresAt: number;
	value: { context_window: number; max_output_tokens: number };
} | null = null;

export async function getContextWindowInfo(): Promise<{
	context_window: number;
	max_output_tokens: number;
} | null> {
	const config = await getActiveConfig();
	if (!config) return null;
	const key = `${config.id}:${config.updated_at?.getTime() ?? 0}`;
	if (
		contextWindowCache &&
		contextWindowCache.key === key &&
		contextWindowCache.expiresAt > Date.now()
	) {
		return contextWindowCache.value;
	}
	const info = await getModelInfo({
		provider: config.provider,
		model_name: config.model_name,
		api_key_encrypted: config.api_key_encrypted,
		base_url: config.base_url,
		max_tokens: config.max_tokens,
	});
	const value = {
		context_window: info.contextWindow,
		max_output_tokens: info.maxTokens,
	};
	contextWindowCache = {
		key,
		expiresAt: Date.now() + CONTEXT_WINDOW_CACHE_TTL_MS,
		value,
	};
	return value;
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
	/** Fires when the client drops the connection: the generation is cancelled, not left running. */
	signal?: AbortSignal,
): AsyncGenerator<string, void, unknown> {
	const systemPrompt = systemPromptForLocale(locale);
	const maybeConfig = await getActiveConfig();
	if (!maybeConfig) {
		yield sse({
			error:
				"AI is not configured. Ask an admin to set up the AI provider in Settings.",
		});
		return;
	}
	const config = maybeConfig; // non-null const, so the inner generator sees it narrowed

	// Claim a generation slot (or a place in line) BEFORE persisting anything,
	// so an over-capacity request is refused cleanly instead of leaving an
	// orphaned user message that the reopen-watcher would poll for forever.
	let queuePosition = 0;
	let ticket: Promise<() => void>;
	try {
		ticket = generationGate.acquire({
			...effectiveGenerationLimits(config),
			signal,
			onPosition: (p) => {
				queuePosition = p;
			},
		});
	} catch (err) {
		if (err instanceof GenerationQueueFullError) {
			yield sse({ error: err.message });
			return;
		}
		if (err instanceof GenerationAbortedError) return;
		throw err;
	}
	// Swallow the rejection until it's observed in the wait loop below —
	// otherwise a client that disconnects while queued leaves an unhandled
	// rejection behind.
	const settledTicket = ticket.then(
		(release) => ({ ok: true as const, release }),
		(err: unknown) => ({ ok: false as const, err }),
	);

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

	// A cancelled generation never produces a reply, so its user message must
	// not stay behind: on reopen the chat would show it as "still thinking".
	const discardUserMessage = () =>
		prisma.ai_messages
			.delete({ where: { id: userMsg.id } })
			.then(() => undefined)
			.catch(() => undefined);

	// Wait for a slot. The place in line is streamed to the client whenever it
	// changes (so the user sees they're queued, not stuck, and doesn't
	// re-send), with the usual heartbeat keeping the connection alive.
	const HEARTBEAT_INTERVAL_MS = 15_000;
	const QUEUE_POLL_MS = 1_000;
	let release: (() => void) | null = null;
	let lastSentPosition = 0;
	let nextHeartbeatAt = Date.now() + HEARTBEAT_INTERVAL_MS;
	if (queuePosition > 0) {
		lastSentPosition = queuePosition;
		yield sse({ queued: queuePosition });
	}
	while (release === null) {
		const outcome = await Promise.race([
			settledTicket,
			new Promise<null>((resolve) =>
				setTimeout(() => resolve(null), QUEUE_POLL_MS),
			),
		]);
		if (outcome) {
			if (!outcome.ok) {
				if (outcome.err instanceof GenerationAbortedError) {
					await discardUserMessage();
					return;
				}
				throw outcome.err;
			}
			release = outcome.release;
			break;
		}
		if (queuePosition !== lastSentPosition) {
			lastSentPosition = queuePosition;
			yield sse({ queued: queuePosition });
		}
		if (Date.now() >= nextHeartbeatAt) {
			nextHeartbeatAt = Date.now() + HEARTBEAT_INTERVAL_MS;
			yield ": heartbeat\n\n";
		}
	}

	// `settled` = the turn reached a terminal SSE event (reply or error). If
	// the router tears the generator down before that (client disconnected
	// while it sat between two pulls), the slot is freed and the orphaned
	// user message discarded here, same as an abort observed mid-await.
	let settled = false;
	try {
		yield* runGeneration();
	} finally {
		release();
		if (!settled && signal?.aborted) await discardUserMessage();
	}

	// Everything from here on holds a generation slot; it's released by the
	// `finally` above no matter how the generator exits (done, error, or the
	// router calling `.return()` on client disconnect).
	async function* runGeneration(): AsyncGenerator<string, void, unknown> {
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
					signal,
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
				if (signal?.aborted || err instanceof GenerationAbortedError) {
					await discardUserMessage();
					return;
				}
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
			settled = true;
			// The client only ever sees a short, generic SSE `error` string below —
			// on purpose (no provider internals leaked to end users) — but that
			// means the ACTUAL cause (timeout, malformed provider response,
			// connection reset, etc.) was previously discarded entirely, making
			// this class of failure undiagnosable from server-side logs alone.
			console.error(
				"[ai-service] streamChat failed for conversation",
				conversation.id,
				lastErr instanceof Error
					? {
							name: lastErr.name,
							message: lastErr.message,
							stack: lastErr.stack,
						}
					: lastErr,
			);
			// Every branch below ends the turn with no assistant reply — leaving
			// the user's message behind would let a retry IN THE SAME
			// CONVERSATION stack two consecutive user-role turns with nothing in
			// between (observed live: a retry after a failed analysis did leave
			// exactly that in the DB), which some providers' chat templates
			// don't tolerate. The abort path already avoids this; every other
			// failure needs the same cleanup, not just "the client disconnected".
			await discardUserMessage();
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

		settled = true;
		yield sse({
			done: true,
			message: {
				id: assistantMsg.id,
				role: "assistant",
				content: fullText,
				proposals: proposals.length ? proposals : null,
				created_at: assistantMsg.created_at?.toISOString(),
				// The chat UI's context-usage bar: this turn's total prompt+
				// completion tokens against the active model's context window
				// (fetched separately, it rarely changes) — what actually
				// determines whether the NEXT message in this conversation
				// will fit.
				input_tokens: inputTokens || null,
				output_tokens: outputTokens || null,
			},
		});
	}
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
		const currentData = (diagram.diagram_data ?? {}) as DiagramMergeData;
		const mergedData = await mergeDiagramNodesAndEdges(
			currentData,
			proposal,
			userId,
		);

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
			updated_node_count: proposal.diagram_node_updates?.length ?? 0,
			updated_edge_count: proposal.diagram_edge_updates?.length ?? 0,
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

	if (proposal.type === "create_linked_diagram") {
		// `target_diagram_id` present means this element was already linked —
		// reconcile into that existing diagram; absent means create a brand
		// new one (named from the proposal's `name`) and link it below. Same
		// merge semantics as `create_diagram`, just against a different
		// diagram's own current content.
		let targetDiagramId = proposal.target_diagram_id;
		let targetDiagram: {
			id: number;
			diagram_data: unknown;
			auto_version: boolean | null;
		} | null = null;

		if (targetDiagramId) {
			targetDiagram = await prisma.diagrams.findUnique({
				where: { id: targetDiagramId },
			});
			if (!targetDiagram) throw new ProposalError("Linked diagram not found");
		} else {
			targetDiagram = await prisma.diagrams.create({
				data: {
					product_id: diagram.product_id,
					name: proposal.name || "Untitled diagram",
					diagram_data: { nodes: [], edges: [] },
				},
			});
			targetDiagramId = targetDiagram.id;
		}

		const targetCurrentData = (targetDiagram.diagram_data ??
			{}) as DiagramMergeData;
		const targetMergedData = await mergeDiagramNodesAndEdges(
			targetCurrentData,
			proposal,
			userId,
		);

		if (targetDiagram.auto_version) {
			try {
				await createVersion(
					targetDiagramId,
					"AI: diagram elements added",
					userId,
				);
			} catch (e) {
				console.error("Failed to create version before AI diagram write", e);
			}
		}

		await prisma.diagrams.update({
			where: { id: targetDiagramId },
			data: { diagram_data: targetMergedData as Prisma.InputJsonValue },
		});

		// Link the parent element (on THIS diagram) to the target diagram —
		// a no-op if it was already linked to the same id, harmless if the
		// element was somehow removed between proposal and approval.
		const parentData = (diagram.diagram_data ?? {}) as DiagramMergeData;
		const parentNodes = (parentData.nodes ?? []) as DiagramMergeNode[];
		const updatedParentNodes = parentNodes.map((n) =>
			n.id === proposal.element_id
				? {
						...n,
						data: { ...(n.data ?? {}), linkedDiagramId: targetDiagramId },
					}
				: n,
		);
		await prisma.diagrams.update({
			where: { id: diagramId },
			data: {
				diagram_data: {
					...parentData,
					nodes: updatedParentNodes,
				} as Prisma.InputJsonValue,
			},
		});

		result = {
			type: "create_linked_diagram",
			diagram_id: targetDiagramId,
			element_id: proposal.element_id,
			created: proposal.target_diagram_id == null,
			node_count: proposal.diagram_nodes?.length ?? 0,
			edge_count: proposal.diagram_edges?.length ?? 0,
			updated_node_count: proposal.diagram_node_updates?.length ?? 0,
			updated_edge_count: proposal.diagram_edge_updates?.length ?? 0,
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

	if (proposal.type === "remove_diagram_node") {
		interface ExistingNode {
			id?: string;
			[k: string]: unknown;
		}
		interface ExistingEdge {
			source?: string;
			target?: string;
			[k: string]: unknown;
		}
		const currentData = (diagram.diagram_data ?? {}) as {
			nodes?: ExistingNode[];
			edges?: ExistingEdge[];
		};
		const removeIds = new Set(proposal.diagram_node_removals ?? []);
		const mergedData = {
			...currentData,
			nodes: (currentData.nodes ?? []).filter(
				(n) => !n.id || !removeIds.has(n.id),
			),
			edges: (currentData.edges ?? []).filter(
				(e) =>
					!(e.source && removeIds.has(e.source)) &&
					!(e.target && removeIds.has(e.target)),
			),
		};

		if (diagram.auto_version) {
			try {
				await createVersion(diagramId, "AI: diagram elements removed", userId);
			} catch (e) {
				console.error("Failed to create version before AI diagram write", e);
			}
		}

		await prisma.diagrams.update({
			where: { id: diagramId },
			data: { diagram_data: mergedData as Prisma.InputJsonValue },
		});

		result = {
			type: "remove_diagram_node",
			removed_count: removeIds.size,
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
				comments: proposal.risk_comment,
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
		// Framework guard: `proposeThreat`/`proposeThreatsBatch` already
		// refuse to CREATE a proposal whose KB threat belongs to a different
		// framework than the model being written to (the system prompt calls
		// this "the most important rule") — but that check runs at proposal
		// time. A proposal that was already sitting in `ai_messages.proposals`
		// from BEFORE that guard existed (or from any other path that never
		// went through it) reaches approval with a mismatched `threat_id`
		// baked in, and nothing here re-validated it — observed live: a
		// Component-Library-curated OWASP Top 10 "SQL Injection" entry ended
		// up saved into a STRIDE model this way. Re-check at the one point
		// that actually writes the row, so no path — old data, a future new
		// one, anything — can slip a wrong-framework threat past this.
		const [threatModel, threatRow] = await Promise.all([
			prisma.models.findUnique({ where: { id: proposal.model_id as number } }),
			prisma.threats.findUnique({
				where: { id: proposal.threat_id as number },
			}),
		]);
		if (
			threatModel &&
			threatRow &&
			threatRow.framework_id !== threatModel.framework_id
		) {
			throw new ProposalError(
				`Threat '${threatRow.name}' belongs to a different framework than this model — refusing to approve it. Dismiss this proposal or re-run the analysis so it's proposed against the correct framework.`,
			);
		}

		// Idempotency guard: `approveAllProposals` re-derives each message's
		// proposal list per iteration (see its own fix note) and a genuine
		// double-click/retry can both re-submit an approval whose JSON status
		// still (incorrectly, before that fix, or just from a race) reads
		// "pending" — without this check each resubmission created ANOTHER
		// row for the same (diagram, element, threat), observed live as
		// several thousand duplicate `diagram_threats` rows on one diagram.
		const existingDt = await prisma.diagram_threats.findFirst({
			where: {
				diagram_id: diagramId,
				element_id: proposal.element_id,
				threat_id: proposal.threat_id as number,
			},
		});
		const dt =
			existingDt ??
			(await prisma.diagram_threats.create({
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
					comments: proposal.risk_comment,
				},
			}));
		result = {
			type: "threat",
			id: dt.id,
			threat_id: proposal.threat_id,
			element_id: proposal.element_id,
			// Distinguishes a genuine new row from "already existed, reused
			// it" — `approveAllProposals`'s created_threats/created_mitigations
			// counts (shown in its "X threats added" toast) only count the
			// former; otherwise a re-run over already-approved proposals
			// would keep claiming things were "added" that were really just
			// reused, exactly the confusing readout this idempotency guard
			// itself was added to stop causing.
			created: existingDt == null,
		};
	} else {
		// mitigation
		// Same framework guard as the threat branch above.
		const [mitigationModel, mitigationRow] = await Promise.all([
			prisma.models.findUnique({ where: { id: proposal.model_id as number } }),
			prisma.mitigations.findUnique({
				where: { id: proposal.mitigation_id as number },
			}),
		]);
		if (
			mitigationModel &&
			mitigationRow &&
			mitigationRow.framework_id !== mitigationModel.framework_id
		) {
			throw new ProposalError(
				`Mitigation '${mitigationRow.name}' belongs to a different framework than this model — refusing to approve it. Dismiss this proposal or re-run the analysis so it's proposed against the correct framework.`,
			);
		}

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
		// Same idempotency guard as the threat branch above.
		const existingDm = await prisma.diagram_mitigations.findFirst({
			where: {
				diagram_id: diagramId,
				element_id: proposal.element_id,
				mitigation_id: proposal.mitigation_id as number,
			},
		});
		const dm =
			existingDm ??
			(await prisma.diagram_mitigations.create({
				data: {
					diagram_id: diagramId,
					model_id: proposal.model_id as number,
					mitigation_id: proposal.mitigation_id as number,
					element_id: proposal.element_id,
					element_type: proposal.element_type || "node",
					threat_id: diagramThreatId,
					status: "proposed",
				},
			}));
		result = {
			type: "mitigation",
			id: dm.id,
			mitigation_id: proposal.mitigation_id,
			element_id: proposal.element_id,
			created: existingDm == null,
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
				// `result.created` is only present for "threat"/"mitigation" (the
				// idempotency-guarded branches above) — absent (undefined) for
				// suggest_kb_threat/suggest_kb_mitigation, which have no
				// existing-row check of their own, so those still count as
				// unconditionally created, matching their prior behavior.
				const genuinelyNew = result.created !== false;
				if ((t === "threat" || t === "suggest_kb_threat") && genuinelyNew)
					createdThreats += 1;
				else if (
					(t === "mitigation" || t === "suggest_kb_mitigation") &&
					genuinelyNew
				)
					createdMitigations += 1;
				// `approveProposal` just persisted this proposal's status as
				// "approved" from ITS OWN copy of the array — but `proposals`
				// here is a snapshot captured once, outer-loop-iteration, for
				// this whole message, so leaving it unpatched would make the
				// NEXT proposal in the same message call `approveProposal`
				// with a stale array that still shows THIS one as "pending",
				// silently reverting it in that next DB write. A message with
				// several dozen proposals (the normal case for a whole-diagram
				// analysis) previously ended up with only its LAST-processed
				// proposal actually staying "approved" — every earlier one
				// looked untouched on reload, inviting a repeat "Approve All"
				// that re-created rows for everything already inserted the
				// first time (observed live: several thousand duplicate
				// `diagram_threats` rows on one diagram). Mirroring the same
				// patch locally keeps every iteration's view current.
				proposals = proposals.map((p) =>
					p.id === current.id ? { ...p, status: "approved" as const } : p,
				);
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

	let release: () => void;
	try {
		release = await generationGate.acquire(effectiveGenerationLimits(config));
	} catch (err) {
		if (err instanceof GenerationQueueFullError)
			throw new ProposalError(err.message);
		throw err;
	}
	let result: Awaited<ReturnType<typeof runtime.completeSimple>>;
	try {
		result = await runtime.completeSimple(model, {
			messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
		});
	} finally {
		release();
	}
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
