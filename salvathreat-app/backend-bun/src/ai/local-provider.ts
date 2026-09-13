/**
 * Discovery-based `registerProvider` config for an OpenAI-compatible server
 * with a configurable base URL — SalvaThreat's `openai_compatible` provider
 * (Azure OpenAI, LiteLLM, a self-hosted gateway, or a local server like
 * LM Studio).
 *
 * This is a close port of the equivalent, already-in-production module at
 * `/home/home/Documentos/repositorios/Harness/backend/src/lib/chat/local.ts`
 * (a sibling, unrelated-by-code project inspected directly to ground
 * docs/bun-migration-plan.md's Fase 8) — same rule, carried over verbatim:
 *
 * **The model catalog is discovered from `GET {baseUrl}/models`, never
 * hard-coded.** A fixed list would go stale the moment someone loads a
 * different model on the server, and `/v1/models` mixes chat models with
 * embedding models — there's no reliable way to tell them apart by name
 * alone, so every announced model is registered and `getModel` is what
 * tells "this model doesn't exist" apart from "the server is down".
 *
 * `contextWindow`/`maxTokens`/`reasoning` are NOT discoverable from
 * `/v1/models` (the SDK requires all three) — they're assumptions here,
 * same as in Harness, with a real-measurement upgrade path (LM Studio's
 * non-standard `/api/v0/models` reports the actually-loaded context) ported
 * too since it's what turned this from "guess 32768 and truncate a model
 * that actually supports 160927" into a real measurement when the server
 * happens to be LM Studio.
 */

export const PROBE_TIMEOUT_MS = 1_500;

/** Local model serving is free — this is a fact, not a "haven't measured yet" placeholder. */
export const ZERO_COST = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
} as const;

/** The three things a local/compatible server doesn't report and the SDK requires. */
export interface Assumptions {
	contextWindow: number;
	maxTokens: number;
	/** Does the model think before answering? Can't tell from `/v1/models` — getting this wrong is expensive: with reasoning on and a low maxTokens, the model spends the whole budget thinking and returns empty content. */
	reasoning: boolean;
}

export type LocalCatalog =
	| {
			reachable: true;
			models: string[];
			error: null;
			measuredContext: MeasuredContext | null;
			/** Per-model `{contextWindow, maxTokens}` read straight off the `/models` listing — see `parseListedLimits`. */
			listedLimits: Map<string, ListedLimits>;
	  }
	| {
			reachable: false;
			models: string[];
			error: string;
			measuredContext: null;
			listedLimits: Map<string, ListedLimits>;
	  };

/**
 * A model's context window and max-output-tokens, when the `/models`
 * listing itself reports them — true for OpenRouter (`context_length` and
 * `top_provider.max_completion_tokens`, both non-standard extensions to the
 * OpenAI schema) and possibly other gateways, `undefined` per-field
 * otherwise. Unlike `MeasuredContext` (LM Studio's *currently loaded*
 * single model), this is available for every model a multi-model gateway
 * lists, which is exactly the OpenRouter case — hundreds of models, each
 * with its own wildly different context size, none of them "loaded" in the
 * single-local-model sense.
 */
export interface ListedLimits {
	contextWindow?: number;
	maxTokens?: number;
}

/** Reads a positive finite number out of an unknown JSON value, or `undefined`. */
function positiveNumber(v: unknown): number | undefined {
	const n = Number(v);
	return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

/**
 * Parses OpenRouter-style per-model limits directly off the standard
 * `/models` list response — no extra request needed, unlike
 * `measureContext`'s LM-Studio-specific route.
 */
function parseListedLimits(data: unknown[]): Map<string, ListedLimits> {
	const out = new Map<string, ListedLimits>();
	for (const entry of data) {
		const m = entry as {
			id?: unknown;
			context_length?: unknown;
			context_window?: unknown;
			top_provider?: { max_completion_tokens?: unknown };
			// llama.cpp's own `/v1/models` response (verified live against a
			// real server): each entry carries `meta.n_ctx` — the context size
			// the server is CURRENTLY loaded with (an admin-set `--ctx-size`,
			// changeable without restarting SalvaThreat), same "actually
			// loaded, not the model's theoretical max" spirit as LM Studio's
			// `loaded_context_length` in `measureContext` above. `n_ctx_train`
			// (the model's trained maximum) is deliberately NOT used here —
			// it's what the model could support with a bigger `--ctx-size`,
			// not what THIS running server will actually give a request.
			meta?: { n_ctx?: unknown };
		};
		if (typeof m.id !== "string" || !m.id.trim()) continue;
		const contextWindow = positiveNumber(
			m.context_length ?? m.context_window ?? m.meta?.n_ctx,
		);
		const maxTokens = positiveNumber(m.top_provider?.max_completion_tokens);
		if (contextWindow === undefined && maxTokens === undefined) continue;
		out.set(m.id.trim(), { contextWindow, maxTokens });
	}
	return out;
}

/**
 * The **measured** context of the currently loaded model, when the server
 * knows how to say so. LM Studio exposes its own route (`/api/v0/models`,
 * outside the OpenAI standard) reporting `loaded_context_length` and
 * `max_context_length` — measurement beats assumption whenever it's
 * available; when the route doesn't exist (most OpenAI-compatible servers),
 * this is `null` and the configured assumption applies instead.
 */
export interface MeasuredContext {
	model: string;
	loaded: number;
	maximum: number;
}

async function measureContext(
	root: string,
	timeoutMs: number,
): Promise<MeasuredContext | null> {
	// `/v1` -> `/api/v0`: same server, different prefix.
	const target = `${root.replace(/\/v1$/, "")}/api/v0/models`;
	try {
		const res = await fetch(target, {
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) return null;
		const body = (await res.json()) as {
			data?: {
				id?: string;
				state?: string;
				loaded_context_length?: number;
				max_context_length?: number;
			}[];
		};
		const loadedEntry = (body.data ?? []).find((m) => m.state === "loaded");
		if (!loadedEntry?.id) return null;
		const window = Number(loadedEntry.loaded_context_length);
		const maximum = Number(loadedEntry.max_context_length);
		if (!Number.isFinite(window) || window <= 0) return null;
		return {
			model: loadedEntry.id,
			loaded: Math.floor(window),
			maximum:
				Number.isFinite(maximum) && maximum > 0
					? Math.floor(maximum)
					: Math.floor(window),
		};
	} catch {
		return null;
	}
}

/** No trailing slash: `${baseUrl}/models` must never become `//models`. */
export function normalizeBaseUrl(raw: string): string {
	return raw.trim().replace(/\/+$/, "");
}

function failureReason(err: unknown): string {
	if (err instanceof Error) {
		if (err.name === "TimeoutError" || err.name === "AbortError")
			return `no response within ${PROBE_TIMEOUT_MS}ms`;
		const code = (err as { code?: unknown }).code;
		if (typeof code === "string" && code !== "")
			return `${code} (${err.message})`;
		return err.message;
	}
	return String(err);
}

/**
 * Reachability probe and catalog discovery in one request. Never throws —
 * the caller needs the reason to display, not an exception to swallow.
 */
export async function discoverModels(
	baseUrl: string,
	opts: { timeoutMs?: number } = {},
): Promise<LocalCatalog> {
	const root = normalizeBaseUrl(baseUrl);
	const target = `${root}/models`;
	const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;

	let res: Response;
	try {
		res = await fetch(target, {
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (err) {
		return {
			reachable: false,
			models: [],
			error: `${target} — ${failureReason(err)}`,
			measuredContext: null,
			listedLimits: new Map(),
		};
	}

	if (!res.ok) {
		return {
			reachable: false,
			models: [],
			measuredContext: null,
			listedLimits: new Map(),
			error: `${target} — responded HTTP ${res.status}`,
		};
	}

	let body: unknown;
	try {
		body = await res.json();
	} catch (err) {
		return {
			reachable: false,
			models: [],
			error: `${target} — ${failureReason(err)}`,
			measuredContext: null,
			listedLimits: new Map(),
		};
	}

	const data = (body as { data?: unknown })?.data;
	if (!Array.isArray(data)) {
		return {
			reachable: false,
			models: [],
			measuredContext: null,
			listedLimits: new Map(),
			error: `${target} — responded with something that isn't a model catalog`,
		};
	}

	const models = data
		.map((m) => (m as { id?: unknown })?.id)
		.filter((id): id is string => typeof id === "string" && id.trim() !== "")
		.map((id) => id.trim());

	return {
		reachable: true,
		models,
		error: null,
		measuredContext: await measureContext(root, timeoutMs),
		listedLimits: parseListedLimits(data),
	};
}

export interface LocalProviderConfig {
	name: string;
	api: "openai-completions";
	baseUrl: string;
	models: {
		id: string;
		name: string;
		reasoning: boolean;
		input: ["text"];
		cost: typeof ZERO_COST;
		contextWindow: number;
		maxTokens: number;
	}[];
}

/**
 * Build the SDK provider config from a **discovered** catalog. Every
 * announced model is registered, not just the one selected in
 * `ai_configs.model_name` — that's what lets `getModel` distinguish "this
 * server doesn't have that model" from "the server is unreachable".
 */
export function buildLocalProviderConfig(
	name: string,
	baseUrl: string,
	models: string[],
	assumptions: Assumptions,
	measuredContext: MeasuredContext | null = null,
	listedLimits: Map<string, ListedLimits> = new Map(),
): LocalProviderConfig {
	return {
		name,
		api: "openai-completions",
		baseUrl: normalizeBaseUrl(baseUrl),
		models: models.map((id) => {
			// Priority: LM Studio's *measured* context for the model actually
			// loaded right now beats everything (it reflects the real,
			// currently-allocated KV cache, not a spec sheet); a multi-model
			// gateway's own per-model listing (OpenRouter's `context_length`)
			// beats the generic assumption, since it's real data about THIS
			// model rather than a guessed default; the assumption is the last
			// resort for a plain OpenAI-compatible server with neither.
			const listed = listedLimits.get(id);
			const measured =
				measuredContext && measuredContext.model === id
					? measuredContext
					: null;
			return {
				id,
				name: id,
				reasoning: assumptions.reasoning,
				input: ["text"],
				cost: ZERO_COST,
				contextWindow:
					measured?.loaded ??
					listed?.contextWindow ??
					assumptions.contextWindow,
				maxTokens:
					measured?.loaded ?? listed?.maxTokens ?? assumptions.maxTokens,
			};
		}),
	};
}

export class LocalServerUnreachable extends Error {
	constructor(readonly reason: string) {
		super(`local server unreachable: ${reason}`);
		this.name = "LocalServerUnreachable";
	}
}

export class LocalServerHasNoModel extends Error {
	constructor(readonly baseUrl: string) {
		super(
			`the local server at ${normalizeBaseUrl(baseUrl)} doesn't announce any model`,
		);
		this.name = "LocalServerHasNoModel";
	}
}
