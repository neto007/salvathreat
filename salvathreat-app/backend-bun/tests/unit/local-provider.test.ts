/**
 * `local-provider.ts` is the discovery layer shared by `openai_compatible`
 * and `openrouter` (see `ai/pi-runtime.ts`) — these are pure unit tests
 * against a fake `/models` server, no LLM needed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
	buildLocalProviderConfig,
	discoverModels,
} from "../../src/ai/local-provider";

let server: ReturnType<typeof Bun.serve> | null = null;

afterEach(() => {
	server?.stop(true);
	server = null;
});

function serveModels(body: unknown, path = "/v1/models"): string {
	server = Bun.serve({
		port: 0,
		fetch(req) {
			const { pathname } = new URL(req.url);
			if (pathname === path) return Response.json(body);
			return new Response("not found", { status: 404 });
		},
	});
	return `http://localhost:${server.port}/v1`;
}

describe("discoverModels — listed per-model limits (OpenRouter-style /models)", () => {
	test("parses context_length and top_provider.max_completion_tokens per model", async () => {
		const baseUrl = serveModels({
			data: [
				{
					id: "anthropic/claude-x",
					context_length: 200_000,
					top_provider: { max_completion_tokens: 8_192 },
				},
				{
					id: "some/tiny-model",
					context_length: 4_096,
				},
				// No numeric limits at all — must not be added to the map, and
				// must not break parsing of the other entries.
				{ id: "embeddings/no-limits-reported" },
			],
		});
		const catalog = await discoverModels(baseUrl);
		expect(catalog.reachable).toBe(true);
		if (!catalog.reachable) return;
		expect(catalog.models).toEqual([
			"anthropic/claude-x",
			"some/tiny-model",
			"embeddings/no-limits-reported",
		]);
		expect(catalog.listedLimits.get("anthropic/claude-x")).toEqual({
			contextWindow: 200_000,
			maxTokens: 8_192,
		});
		expect(catalog.listedLimits.get("some/tiny-model")).toEqual({
			contextWindow: 4_096,
			maxTokens: undefined,
		});
		expect(catalog.listedLimits.has("embeddings/no-limits-reported")).toBe(
			false,
		);
		// A plain LM Studio / Ollama server never reports this — measuredContext
		// (the separate `/api/v0/models` probe) is what covers that case instead.
		expect(catalog.measuredContext).toBeNull();
	});

	test("parses a llama.cpp /v1/models response's meta.n_ctx (verified live against a real server)", async () => {
		const baseUrl = serveModels({
			models: [
				{
					name: "/srv/models/qwen38-cyber/Qwen3.8-27B-Uncensored-Cyber-Q4_K_M.gguf",
					model:
						"/srv/models/qwen38-cyber/Qwen3.8-27B-Uncensored-Cyber-Q4_K_M.gguf",
				},
			],
			object: "list",
			data: [
				{
					id: "/srv/models/qwen38-cyber/Qwen3.8-27B-Uncensored-Cyber-Q4_K_M.gguf",
					object: "model",
					owned_by: "llamacpp",
					meta: {
						n_ctx: 167_936,
						// The model's TRAINED max — deliberately must NOT be what
						// gets used; a bigger number here that leaked through
						// would tell the analysis it has far more room than this
						// actually-running server's `--ctx-size` really allows.
						n_ctx_train: 262_144,
						n_vocab: 248_320,
					},
				},
			],
		});
		const catalog = await discoverModels(baseUrl);
		expect(catalog.reachable).toBe(true);
		if (!catalog.reachable) return;
		const id =
			"/srv/models/qwen38-cyber/Qwen3.8-27B-Uncensored-Cyber-Q4_K_M.gguf";
		expect(catalog.listedLimits.get(id)).toEqual({
			contextWindow: 167_936,
			maxTokens: undefined,
		});
	});

	test("a plain OpenAI-compatible /models response (no limits) yields an empty map, not an error", async () => {
		const baseUrl = serveModels({
			data: [{ id: "llama-3.2" }, { id: "mistral-7b" }],
		});
		const catalog = await discoverModels(baseUrl);
		expect(catalog.reachable).toBe(true);
		if (!catalog.reachable) return;
		expect(catalog.listedLimits.size).toBe(0);
	});

	test("an unreachable server still returns an (empty) listedLimits map, never undefined", async () => {
		const catalog = await discoverModels("http://localhost:1", {
			timeoutMs: 200,
		});
		expect(catalog.reachable).toBe(false);
		expect(catalog.listedLimits.size).toBe(0);
	});
});

describe("buildLocalProviderConfig — context window priority", () => {
	test("listed context_length is used when there's no LM Studio measurement", () => {
		const config = buildLocalProviderConfig(
			"test-provider",
			"http://localhost:1234/v1",
			["anthropic/claude-x"],
			{ contextWindow: 32_768, maxTokens: 8_192, reasoning: false },
			null,
			new Map([
				["anthropic/claude-x", { contextWindow: 200_000, maxTokens: 8_192 }],
			]),
		);
		expect(config.models[0]?.contextWindow).toBe(200_000);
		expect(config.models[0]?.maxTokens).toBe(8_192);
	});

	test("LM Studio's measured context wins over a listed value for the same model", () => {
		const config = buildLocalProviderConfig(
			"test-provider",
			"http://localhost:1234/v1",
			["some-model"],
			{ contextWindow: 32_768, maxTokens: 8_192, reasoning: false },
			{ model: "some-model", loaded: 65_536, maximum: 131_072 },
			new Map([["some-model", { contextWindow: 4_096, maxTokens: 2_048 }]]),
		);
		expect(config.models[0]?.contextWindow).toBe(65_536);
	});

	test("falls back to the generic assumption when neither measured nor listed data exists", () => {
		const config = buildLocalProviderConfig(
			"test-provider",
			"http://localhost:1234/v1",
			["mystery-model"],
			{ contextWindow: 32_768, maxTokens: 8_192, reasoning: false },
		);
		expect(config.models[0]?.contextWindow).toBe(32_768);
		expect(config.models[0]?.maxTokens).toBe(8_192);
	});

	test("a listed value for a DIFFERENT model in the same server never leaks onto this one", () => {
		const config = buildLocalProviderConfig(
			"test-provider",
			"http://localhost:1234/v1",
			["model-a", "model-b"],
			{ contextWindow: 32_768, maxTokens: 8_192, reasoning: false },
			null,
			new Map([["model-a", { contextWindow: 200_000, maxTokens: 8_192 }]]),
		);
		const a = config.models.find((m) => m.id === "model-a");
		const b = config.models.find((m) => m.id === "model-b");
		expect(a?.contextWindow).toBe(200_000);
		expect(b?.contextWindow).toBe(32_768);
	});
});
