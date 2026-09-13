/** Port of `backend/app/schemas/ai.py`'s conversation/message classes. */
import { z } from "zod";

export const ConversationCreateSchema = z.object({
	diagram_id: z.number().int(),
	title: z.string().nullable().optional().default(null),
});

export const ProposalActionRequestSchema = z.object({
	proposal_id: z.string(),
});

export const AnalyzeDiagramRequestSchema = z.object({
	diagram_id: z.number().int(),
});

export const ClassifyElementsRequestSchema = z.object({
	elements: z.array(
		z.object({
			id: z.string(),
			label: z.string(),
			style: z.string().default(""),
		}),
	),
});

export interface ConversationRow {
	id: number;
	diagram_id: number;
	user_id: number;
	title: string | null;
	created_at: Date | null;
	updated_at: Date | null;
}

/** Field order matches `schemas/ai.py::ConversationResponse` exactly. */
export function serializeConversation(c: ConversationRow) {
	return {
		id: c.id,
		diagram_id: c.diagram_id,
		user_id: c.user_id,
		title: c.title,
		created_at: (c.created_at ?? new Date()).toISOString(),
		updated_at: (c.updated_at ?? new Date()).toISOString(),
	};
}

export interface MessageRow {
	id: number;
	conversation_id: number;
	role: string;
	content: string;
	proposals: unknown;
	created_at: Date | null;
	image_attachments?: unknown;
	input_tokens?: number | null;
	output_tokens?: number | null;
}

/**
 * Field order matches `schemas/ai.py::MessageResponse` exactly, plus
 * Bun-only fields (not part of the Python port) appended at the end so they
 * never shift the ported field order: `image_attachments` (chat image
 * uploads) and `input_tokens`/`output_tokens` (the chat UI's context-usage
 * bar — this turn's prompt size is the actual number the NEXT message in
 * this conversation has to fit alongside, so it's what the bar shows).
 */
export function serializeMessage(m: MessageRow) {
	return {
		id: m.id,
		conversation_id: m.conversation_id,
		role: m.role,
		content: m.content,
		proposals: m.proposals ?? null,
		created_at: (m.created_at ?? new Date()).toISOString(),
		image_attachments: m.image_attachments ?? null,
		input_tokens: m.input_tokens ?? null,
		output_tokens: m.output_tokens ?? null,
	};
}

/** Field order matches `schemas/ai.py::ConversationWithMessages` (extends ConversationResponse, adds `messages`). */
export function serializeConversationWithMessages(
	c: ConversationRow,
	messages: MessageRow[],
) {
	return {
		...serializeConversation(c),
		messages: messages.map(serializeMessage),
	};
}
