/**
 * Builds a Pi `ModelRuntime` + `Model` from a SalvaThreat `ai_configs` row.
 *
 * The credential-handling rule is the exact one already proven in
 * production at
 * `/home/home/Documentos/repositorios/Harness/backend/src/lib/chat/credencial.ts`
 * (a sibling, unrelated-by-code project inspected directly to ground
 * docs/bun-migration-plan.md's Fase 8): the API key is handed to the SDK via
 * `setRuntimeApiKey`, which lives only in memory for the life of the
 * process — never written to `~/.pi/auth.json` or any other on-disk
 * credential store.
 *
 * `provider = "openai_compatible"` (SalvaThreat's Azure OpenAI / LiteLLM /
 * self-hosted gateway case, which also covers a local server like
 * LM Studio) maps to `ai/local-provider.ts`'s discovery-based provider
 * config — a direct port of Harness's `lib/chat/local.ts` — instead of
 * trusting `ai_configs.model_name` blindly: the base URL is queried for its
 * real `/v1/models` catalog first, exactly like Harness does for its own
 * "local" provider family, so `getModel` can tell "this server doesn't have
 * that model" apart from "the server is unreachable".
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { decryptApiKey } from "./encryption";
import {
	buildLocalProviderConfig,
	discoverModels,
	LocalServerHasNoModel,
	LocalServerUnreachable,
} from "./local-provider";

export interface AIConfigForRuntime {
	provider: string; // "openai" | "anthropic" | "openai_compatible" | "openrouter"
	model_name: string;
	api_key_encrypted: Buffer | Uint8Array;
	base_url: string | null;
	max_tokens: number | null;
}

const CUSTOM_PROVIDER_ID = "salvathreat-openai-compatible";
const OPENROUTER_PROVIDER_ID = "salvathreat-openrouter";
/** OpenRouter is itself an OpenAI-compatible endpoint — same discovery-based
 * path as `openai_compatible`, just with this fixed, well-known base URL so
 * an admin never has to type or remember it. */
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * Same assumptions Harness's default local config uses (`credencial.ts`)
 * for context window and max tokens when the server doesn't expose LM
 * Studio's measurement route — `reasoning: false` because SalvaThreat's
 * conversational threat-modeling prompts are ordinary chat, not reasoning-
 * model workloads.
 */
const ASSUMPTIONS = {
	contextWindow: 32_768,
	maxTokens: 8_192,
	reasoning: false,
};

export class UnknownModelError extends Error {}

/**
 * Resolve the `ModelRuntime` + `Model` pair for a stored AI config. Decrypts
 * the API key only for the duration of this call.
 */
export async function resolveRuntimeAndModel(
	config: AIConfigForRuntime,
): Promise<{ runtime: ModelRuntime; model: Model<Api> }> {
	// `ai_configs.api_key_encrypted` is a raw-bytes DB column holding the
	// Fernet token's ASCII characters (Python: `Fernet.encrypt()` returns
	// `bytes`, stored as-is in a `LargeBinary` column) — decode to the token
	// string `decryptApiKey` expects before decrypting.
	const apiKey = decryptApiKey(
		Buffer.from(config.api_key_encrypted).toString("utf-8"),
	);
	const runtime = await ModelRuntime.create({ allowModelNetwork: false });

	if (
		config.provider === "openai_compatible" ||
		config.provider === "openrouter"
	) {
		const isOpenRouter = config.provider === "openrouter";
		// openai_compatible has no default — a self-hosted/Azure/LiteLLM
		// endpoint could be anywhere, so the admin must say where. OpenRouter
		// has exactly one well-known endpoint, so an explicit base_url is
		// optional and only needed to point at a compatible proxy in front of it.
		const baseUrl =
			config.base_url || (isOpenRouter ? OPENROUTER_BASE_URL : null);
		if (!baseUrl) {
			throw new Error("base_url is required for openai_compatible provider");
		}
		const providerId = isOpenRouter
			? OPENROUTER_PROVIDER_ID
			: CUSTOM_PROVIDER_ID;

		const catalog = await discoverModels(baseUrl);
		if (!catalog.reachable) {
			throw new LocalServerUnreachable(catalog.error);
		}
		if (catalog.models.length === 0) {
			throw new LocalServerHasNoModel(baseUrl);
		}

		const assumptions = config.max_tokens
			? { ...ASSUMPTIONS, maxTokens: config.max_tokens }
			: ASSUMPTIONS;
		const providerConfig = buildLocalProviderConfig(
			providerId,
			baseUrl,
			catalog.models,
			assumptions,
			catalog.measuredContext,
			catalog.listedLimits,
		);
		runtime.registerProvider(providerId, providerConfig);
		// A local server needs no key (the admin may leave it blank), but the
		// SDK treats an empty key as "provider not configured" — send a
		// harmless placeholder; LM Studio/Ollama ignore the header. OpenRouter
		// always has a real key here — the config schema requires one for it.
		await runtime.setRuntimeApiKey(providerId, apiKey || "not-needed");

		const model = runtime.getModel(providerId, config.model_name);
		if (!model) {
			throw new UnknownModelError(
				`Model '${config.model_name}' was not announced by the server at ${baseUrl} (it announces: ${catalog.models.join(", ")})`,
			);
		}
		return { runtime, model };
	}

	// "openai" / "anthropic" — Pi's built-in catalog for these canonical provider ids.
	// Not exercised against a real OpenAI/Anthropic credential in this port (none
	// available in this environment) — only the openai_compatible path above was
	// verified end to end, against a real local LM Studio server. If
	// `config.model_name` isn't in Pi's bundled static catalog (no network
	// refresh here — `allowModelNetwork: false`, the same conservative choice
	// Harness makes for its cloud path), this throws `UnknownModelError` instead
	// of silently falling back to some other model.
	await runtime.setRuntimeApiKey(config.provider, apiKey);
	const model = runtime.getModel(config.provider, config.model_name);
	if (!model) {
		throw new UnknownModelError(
			`Model '${config.model_name}' not found in the '${config.provider}' catalog`,
		);
	}
	return { runtime, model };
}

/**
 * The active model's real context window / max output tokens — for the
 * chat UI's context-usage bar. Resolves the same way a chat turn does (same
 * discovery, same measurement), so what's displayed is what the next
 * request will actually be limited by, not a guess made ahead of time.
 */
export async function getModelInfo(
	config: AIConfigForRuntime,
): Promise<{ contextWindow: number; maxTokens: number }> {
	const { model } = await resolveRuntimeAndModel(config);
	return { contextWindow: model.contextWindow, maxTokens: model.maxTokens };
}
