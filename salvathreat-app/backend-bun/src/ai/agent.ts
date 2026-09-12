/**
 * The tool-calling loop itself. Port of what `pydantic_ai.Agent.run()` does
 * internally in `backend/app/ai/agent.py::build_agent` — call the model,
 * execute any tool calls it makes, feed the results back, repeat until it
 * stops calling tools and returns a final text answer.
 *
 * Built directly against `ModelRuntime.complete()` (a single non-streaming
 * request/response pair) rather than the Pi SDK's own `AgentSession` —
 * `AgentSession` is built around an on-disk, resumable coding-agent session
 * (skills, extensions, `SessionManager` persistence) that SalvaThreat's
 * per-request, DB-backed conversation model doesn't need or want; the
 * lower-level `Context`/`Tool`/`ToolResultMessage` primitives it's built on
 * map onto this stateless loop directly. This also matches what Python
 * actually does: `agent.run()` is a single blocking call — the "streaming"
 * the client sees (`stream_chat` in `ai_service.py`) is the FULL text
 * re-chunked into fake SSE deltas afterward, not real token streaming from
 * the provider. See `services/ai-service.ts`.
 */
import type {
	Api,
	AssistantMessage,
	Context,
	ImageContent,
	Message,
	Model,
	TextContent,
} from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ToolDeps, ToolSpec } from "./tools";

export interface AgentTurnResult {
	finalText: string;
	proposals: ToolDeps["proposals"];
	inputTokens: number;
	outputTokens: number;
}

export class ToolSchemaRejectedError extends Error {}
export class AgentStepLimitError extends Error {}

const MAX_STEPS = 150; // mirrors Python's `UsageLimits(request_limit=150)`

function extractText(message: AssistantMessage): string {
	return message.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text",
		)
		.map((block) => block.text)
		.join("");
}

/** Detects a gateway rejecting our tool-calling schemas (Azure OpenAI / LiteLLM — same class as Python's `_is_tool_schema_error`). */
export function isToolSchemaError(err: unknown): boolean {
	const text = String(err instanceof Error ? err.message : err).toLowerCase();
	return /tools\[\d+\]\.function\.parameters|invalid schema for function/.test(
		text,
	);
}

export function isRateLimitError(err: unknown): boolean {
	const text = String(err instanceof Error ? err.message : err).toLowerCase();
	return (
		text.includes("429") ||
		text.includes("rate limit") ||
		text.includes("rate_limit_exceeded")
	);
}

/**
 * Run one full agent turn: send `userMessage` (with `priorMessages` as
 * history), execute any tool calls the model makes, and return once it
 * produces a final text-only response.
 */
export async function runAgentTurn(
	runtime: ModelRuntime,
	model: Model<Api>,
	systemPrompt: string,
	tools: ToolSpec[],
	priorMessages: Message[],
	userMessage: string | (TextContent | ImageContent)[],
	deps: ToolDeps,
	onToolEvent?: (event: {
		toolCallId: string;
		toolName: string;
		args: unknown;
		result?: unknown;
		isError?: boolean;
	}) => void,
): Promise<AgentTurnResult> {
	const context: Context = {
		systemPrompt,
		messages: [
			...priorMessages,
			{ role: "user", content: userMessage, timestamp: Date.now() },
		],
		tools: tools.map((t) => ({
			name: t.name,
			description: t.description,
			parameters: t.parameters,
		})),
	};

	let inputTokens = 0;
	let outputTokens = 0;

	for (let step = 0; step < MAX_STEPS; step++) {
		let response: AssistantMessage;
		try {
			response = await runtime.complete(model, context);
		} catch (err) {
			if (isToolSchemaError(err))
				throw new ToolSchemaRejectedError(
					err instanceof Error ? err.message : String(err),
				);
			throw err;
		}

		inputTokens += response.usage?.input ?? 0;
		outputTokens += response.usage?.output ?? 0;
		context.messages.push(response);

		const toolCalls = response.content.filter(
			(
				block,
			): block is {
				type: "toolCall";
				id: string;
				name: string;
				arguments: Record<string, unknown>;
			} => block.type === "toolCall",
		);

		if (toolCalls.length === 0) {
			return {
				finalText: extractText(response),
				proposals: deps.proposals,
				inputTokens,
				outputTokens,
			};
		}

		for (const call of toolCalls) {
			const spec = tools.find((t) => t.name === call.name);
			let resultText: string;
			let isError = false;
			try {
				if (!spec) {
					resultText = `Unknown tool: ${call.name}`;
					isError = true;
				} else {
					const result = await spec.execute(deps, call.arguments);
					resultText =
						typeof result === "string" ? result : JSON.stringify(result);
				}
			} catch (err) {
				isError = true;
				resultText = `Error: ${err instanceof Error ? err.message : String(err)}`;
			}
			onToolEvent?.({
				toolCallId: call.id,
				toolName: call.name,
				args: call.arguments,
				result: resultText,
				isError,
			});
			context.messages.push({
				role: "toolResult",
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: "text", text: resultText }],
				isError,
				timestamp: Date.now(),
			});
		}
	}

	throw new AgentStepLimitError(
		`Agent exceeded ${MAX_STEPS} tool-calling steps without producing a final answer`,
	);
}
