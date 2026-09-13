/**
 * Port of `backend/app/routers/ai_conversations.py`.
 *
 * `_assert_owner` uses `current_user.role`, not `effective_role` — same
 * documented quirk family as finding #2 (products.py) and its siblings.
 * Ported as-is.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import {
	canEditProduct,
	PermissionDenied,
	requireStandardOrAdmin,
} from "../auth/permissions";
import type { AuthUser } from "../auth/types";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	AnalyzeDiagramRequestSchema,
	ClassifyElementsRequestSchema,
	ConversationCreateSchema,
	ProposalActionRequestSchema,
	serializeConversation,
	serializeConversationWithMessages,
	serializeMessage,
} from "../schemas/ai-conversation";
import {
	approveAllProposals,
	approveProposal,
	classifyDiagramElements,
	dismissProposal,
	getActiveConfig,
	getContextWindowInfo,
	type ImageAttachment,
	ProposalError,
	streamChat,
} from "../services/ai-service";
import { parseJsonBody } from "../validate";

export const aiConversationsRouter = new Hono<AppEnv>();
aiConversationsRouter.use("*", requireAuth);

// Canonical instruction for a one-click, whole-diagram STRIDE analysis.
const DIAGRAM_ANALYSIS_PROMPT =
	"Perform a comprehensive threat model of this entire diagram. " +
	"For every element (process, data store, external entity, data flow, and trust " +
	"boundary), systematically work through the STRIDE categories (Spoofing, " +
	"Tampering, Repudiation, Information disclosure, Denial of service, Elevation " +
	"of privilege) and identify the threats that genuinely apply. For each threat " +
	"you find, call propose_threat, and where a control is warranted call " +
	"propose_mitigation linked to that threat. Prefer knowledge-base entries when " +
	"they fit. Do not invent elements that are not in the diagram. Finish with a " +
	"short summary of the most important risks.";

function assertOwner(conversation: { user_id: number }, user: AuthUser): void {
	// NOTE: `role`, not `effectiveRole` — see file-level comment.
	if (conversation.user_id !== user.id && user.role !== "admin") {
		throw new HttpError(403, "Not authorized to access this conversation");
	}
}

// ── Conversations ──────────────────────────────────────────────────────────

aiConversationsRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const diagramId = c.req.query("diagram_id");
	const conversations = await prisma.ai_conversations.findMany({
		where: {
			user_id: user.id,
			...(diagramId ? { diagram_id: Number(diagramId) } : {}),
		},
		orderBy: { updated_at: "desc" },
	});
	return c.json(conversations.map((conv) => serializeConversation(conv)));
});

aiConversationsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, ConversationCreateSchema);

	const diagram = await prisma.diagrams.findUnique({
		where: { id: body.diagram_id },
	});
	if (!diagram) {
		throw new HttpError(404, "Diagram not found");
	}

	const conv = await prisma.ai_conversations.create({
		data: { diagram_id: body.diagram_id, user_id: user.id, title: body.title },
	});
	return c.json(serializeConversation(conv), 201);
});

aiConversationsRouter.post("/analyze-diagram", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, AnalyzeDiagramRequestSchema);

	const diagram = await prisma.diagrams.findUnique({
		where: { id: body.diagram_id },
		include: { products: { include: { product_collaborators: true } } },
	});
	if (!diagram) {
		throw new HttpError(404, "Diagram not found");
	}
	if (!canEditProduct(user, diagram.products)) {
		throw new PermissionDenied("Not authorized to analyze this diagram");
	}

	if ((await getActiveConfig()) === null) {
		throw new HttpError(
			400,
			"AI is not configured. Ask an admin to set up the AI provider in Settings.",
		);
	}

	const conv = await prisma.ai_conversations.create({
		data: {
			diagram_id: body.diagram_id,
			user_id: user.id,
			title: "AI Threat Analysis",
		},
	});
	return c.json(
		{
			conversation_id: conv.id,
			diagram_id: body.diagram_id,
			prompt: DIAGRAM_ANALYSIS_PROMPT,
		},
		201,
	);
});

// ── Active model's context window (chat UI's context-usage bar) ────────────
// Registered before the dynamic `/:conversationId` GET route below — Hono
// matches path registrations in order, and "model-info" would otherwise be
// swallowed as a (nonexistent, 404-ing) conversation id.
aiConversationsRouter.get("/model-info", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	try {
		const info = await getContextWindowInfo();
		if (!info) return c.json(null);
		return c.json(info);
	} catch (err) {
		// Provider unreachable, misconfigured, etc. — the bar just doesn't
		// render client-side; this is display-only, never worth a hard error
		// in the middle of someone trying to use the chat.
		c.get("logger")?.warn(
			{ err },
			"model-info: could not resolve context window",
		);
		return c.json(null);
	}
});

aiConversationsRouter.get("/:conversationId", async (c) => {
	const conversationId = Number(c.req.param("conversationId"));
	const user = getCurrentUser(c);
	const conv = await prisma.ai_conversations.findUnique({
		where: { id: conversationId },
	});
	if (!conv) {
		throw new HttpError(404, "Conversation not found");
	}
	assertOwner(conv, user);
	const messages = await prisma.ai_messages.findMany({
		where: { conversation_id: conversationId },
		orderBy: { id: "asc" },
	});
	return c.json(serializeConversationWithMessages(conv, messages));
});

aiConversationsRouter.delete("/:conversationId", async (c) => {
	const conversationId = Number(c.req.param("conversationId"));
	const user = getCurrentUser(c);
	const conv = await prisma.ai_conversations.findUnique({
		where: { id: conversationId },
	});
	if (!conv) {
		throw new HttpError(404, "Conversation not found");
	}
	assertOwner(conv, user);
	await prisma.ai_conversations.delete({ where: { id: conversationId } });
	return c.body(null, 204);
});

// ── Messages / Chat ────────────────────────────────────────────────────────

aiConversationsRouter.get("/:conversationId/messages", async (c) => {
	const conversationId = Number(c.req.param("conversationId"));
	const user = getCurrentUser(c);
	const conv = await prisma.ai_conversations.findUnique({
		where: { id: conversationId },
	});
	if (!conv) {
		throw new HttpError(404, "Conversation not found");
	}
	assertOwner(conv, user);
	const messages = await prisma.ai_messages.findMany({
		where: { conversation_id: conversationId },
		orderBy: { id: "asc" },
	});
	return c.json(messages.map((m) => serializeMessage(m)));
});

aiConversationsRouter.post("/:conversationId/messages", async (c) => {
	const conversationId = Number(c.req.param("conversationId"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const conv = await prisma.ai_conversations.findUnique({
		where: { id: conversationId },
	});
	if (!conv) {
		throw new HttpError(404, "Conversation not found");
	}
	assertOwner(conv, user);

	const body = (await c.req.json().catch(() => ({}))) as {
		content?: string;
		images?: { data?: string; mimeType?: string }[];
	};
	const userMessage = (body.content ?? "").trim();
	if (!userMessage) {
		throw new HttpError(400, "Message content is required");
	}

	// ~5MB per image, base64-encoded (base64 runs ~4/3 the raw byte size).
	const MAX_IMAGE_BASE64_CHARS = 7_000_000;
	const images: ImageAttachment[] = (body.images ?? []).map((img, i) => {
		const data = (img.data ?? "").trim();
		const mimeType = (img.mimeType ?? "").trim();
		if (!data || !mimeType) {
			throw new HttpError(400, `images[${i}] requires both data and mimeType`);
		}
		if (!mimeType.startsWith("image/")) {
			throw new HttpError(400, `images[${i}].mimeType must be an image/* type`);
		}
		if (data.length > MAX_IMAGE_BASE64_CHARS) {
			throw new HttpError(400, `images[${i}] exceeds the 5MB size limit`);
		}
		return { data, mimeType };
	});

	const activeModelIdParam = c.req.query("active_model_id");
	const frameworkIdParam = c.req.query("framework_id");
	const activeModelId = activeModelIdParam ? Number(activeModelIdParam) : null;
	const frameworkId = frameworkIdParam ? Number(frameworkIdParam) : null;

	// When the client goes away (tab closed, navigation, Stop button) the
	// generation is cancelled rather than left running: on a single local
	// model an orphaned generation would keep hogging the GPU and its queue
	// slot for minutes with nobody left to receive the reply.
	const cancel = new AbortController();
	const onClientAbort = () => cancel.abort();
	c.req.raw.signal.addEventListener("abort", onClientAbort, { once: true });

	const generator = streamChat(
		conv,
		userMessage,
		activeModelId,
		frameworkId,
		user.locale,
		images,
		cancel.signal,
	);
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		cancel() {
			cancel.abort();
			c.req.raw.signal.removeEventListener("abort", onClientAbort);
			generator.return(undefined).catch(() => {});
		},
		async pull(controller) {
			try {
				const { value, done } = await generator.next();
				if (done) {
					c.req.raw.signal.removeEventListener("abort", onClientAbort);
					controller.close();
					return;
				}
				controller.enqueue(encoder.encode(value));
			} catch (err) {
				c.get("logger")?.error({ err }, "send_message: stream failed");
				// The client's connection (or, previously, Bun's HTTP idleTimeout)
				// may have already torn down this stream out from under us —
				// enqueue/close on an already-closed controller throws, and
				// since we're already in the failure path there's nothing more
				// useful to do with that than swallow it.
				try {
					controller.enqueue(
						encoder.encode(
							`data: ${JSON.stringify({ error: "Request failed. Please try again later." })}\n\n`,
						),
					);
					controller.close();
				} catch {
					// stream already closed; nothing to report to.
				}
				// Whatever just threw, `generator` is left suspended mid-`yield`
				// (the `await generator.next()` above never got to observe its
				// own completion) — its `finally` blocks, which release this
				// conversation's generation-gate slot and discard an orphaned
				// user message, never run on their own from here. Without this,
				// a client that disconnects at exactly the wrong instant (this
				// enqueue racing a `cancel()`-driven teardown) leaks the slot
				// PERMANENTLY: with a local provider's concurrency limit of 1,
				// that's every future generation stuck in an unadvancing queue
				// until the process is restarted (observed live). `.return()`
				// on an already-finished generator is a documented no-op, so
				// this is safe to call unconditionally, even if `cancel()`
				// already called it for the same reason.
				await generator.return(undefined).catch(() => {});
			}
		},
	});

	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			"X-Accel-Buffering": "no",
		},
	});
});

// ── Proposal Actions ───────────────────────────────────────────────────────

aiConversationsRouter.post(
	"/:conversationId/messages/:messageId/approve-proposal",
	async (c) => {
		const conversationId = Number(c.req.param("conversationId"));
		const messageId = Number(c.req.param("messageId"));
		const user = getCurrentUser(c);
		requireStandardOrAdmin(user);

		const conv = await prisma.ai_conversations.findUnique({
			where: { id: conversationId },
		});
		if (!conv) {
			throw new HttpError(404, "Conversation not found");
		}
		assertOwner(conv, user);

		const message = await prisma.ai_messages.findUnique({
			where: { id: messageId },
		});
		if (!message) {
			throw new HttpError(404, "Message not found");
		}

		const body = await parseJsonBody(c, ProposalActionRequestSchema);
		try {
			const result = await approveProposal(
				message,
				body.proposal_id,
				conv.diagram_id,
				user.id,
			);
			return c.json(result);
		} catch (err) {
			if (err instanceof ProposalError) throw new HttpError(400, err.message);
			throw err;
		}
	},
);

aiConversationsRouter.post(
	"/:conversationId/messages/:messageId/dismiss-proposal",
	async (c) => {
		const conversationId = Number(c.req.param("conversationId"));
		const messageId = Number(c.req.param("messageId"));
		const user = getCurrentUser(c);

		const conv = await prisma.ai_conversations.findUnique({
			where: { id: conversationId },
		});
		if (!conv) {
			throw new HttpError(404, "Conversation not found");
		}
		assertOwner(conv, user);

		const message = await prisma.ai_messages.findUnique({
			where: { id: messageId },
		});
		if (!message) {
			throw new HttpError(404, "Message not found");
		}

		const body = await parseJsonBody(c, ProposalActionRequestSchema);
		try {
			await dismissProposal(message, body.proposal_id);
			return c.json({ status: "dismissed" });
		} catch (err) {
			if (err instanceof ProposalError) throw new HttpError(400, err.message);
			throw err;
		}
	},
);

aiConversationsRouter.post("/:conversationId/approve-all", async (c) => {
	const conversationId = Number(c.req.param("conversationId"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const conv = await prisma.ai_conversations.findUnique({
		where: { id: conversationId },
	});
	if (!conv) {
		throw new HttpError(404, "Conversation not found");
	}
	assertOwner(conv, user);

	const result = await approveAllProposals(
		conversationId,
		conv.diagram_id,
		user.id,
	);
	return c.json(result);
});

// ── AI-assisted DrawIO element classification ──────────────────────────────

aiConversationsRouter.post("/classify-elements", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, ClassifyElementsRequestSchema);

	if (body.elements.length === 0) {
		return c.json([]);
	}

	try {
		const results = await classifyDiagramElements(body.elements);
		return c.json(results);
	} catch (err) {
		if (err instanceof ProposalError) throw new HttpError(400, err.message);
		c.get("logger")?.error({ err }, "classify_elements endpoint error");
		throw new HttpError(
			500,
			"AI classification failed. Please try again later.",
		);
	}
});
