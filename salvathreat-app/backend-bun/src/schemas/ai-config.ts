/** Port of `backend/app/schemas/ai.py`'s `AIConfig*` classes. */
import { z } from "zod";

export const AIProviderSchema = z.enum([
	"openai",
	"anthropic",
	"openai_compatible",
	// OpenRouter is itself an OpenAI-compatible endpoint (discovery-based,
	// same as openai_compatible in ai/pi-runtime.ts) but gets its own value
	// rather than reusing openai_compatible with a well-known base_url: a
	// distinct, explicit value here means the UI never has to guess "is this
	// saved openai_compatible config actually pointed at OpenRouter?" by
	// sniffing the base_url string.
	"openrouter",
]);

function validateBaseUrl(
	v: string | null | undefined,
): string | null | undefined {
	if (v == null) return v;
	const trimmed = v.trim().replace(/\/+$/, "");
	if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
		throw new Error("base_url must start with http:// or https://");
	}
	return trimmed;
}

/**
 * Admission limits for generations (see `ai/generation-gate.ts`). `null`
 * means "use the provider default" — 1 concurrent generation for a local
 * OpenAI-compatible server, more for cloud providers.
 */
const MaxConcurrencySchema = z
	.number()
	.int()
	.nullable()
	.optional()
	.refine(
		(v) => v == null || (v >= 1 && v <= 32),
		"max_concurrency must be between 1 and 32",
	);
const MaxQueueSchema = z
	.number()
	.int()
	.nullable()
	.optional()
	.refine(
		(v) => v == null || (v >= 0 && v <= 50),
		"max_queue must be between 0 and 50",
	);

export const AIConfigCreateSchema = z
	.object({
		provider: AIProviderSchema,
		model_name: z
			.string()
			.transform((v) => v.trim())
			.refine((v) => v.length > 0, "model_name must not be empty"),
		// Optional only for openai_compatible: a local server (LM Studio,
		// Ollama) ignores the Authorization header, so there is nothing to
		// enter — enforced by the refine below. Cloud providers still need one.
		api_key: z
			.string()
			.optional()
			.default("")
			.transform((v) => v.trim()),
		base_url: z
			.string()
			.nullable()
			.optional()
			.transform((v) => validateBaseUrl(v) ?? null),
		// Threat modeling is an analytical task (find and justify what genuinely
		// applies from the diagram's real signals), not a creative one — a lower
		// default favors consistent, grounded answers over varied phrasing. An
		// admin who wants more variety can still raise it in Settings.
		temperature: z
			.number()
			.default(0.3)
			.refine(
				(v) => v >= 0.0 && v <= 2.0,
				"temperature must be between 0.0 and 2.0",
			),
		max_tokens: z
			.number()
			.int()
			.default(4096)
			.refine(
				(v) => v >= 256 && v <= 128000,
				"max_tokens must be between 256 and 128000",
			),
		max_concurrency: MaxConcurrencySchema,
		max_queue: MaxQueueSchema,
	})
	.refine((v) => v.provider !== "openai_compatible" || Boolean(v.base_url), {
		message: "base_url is required for openai_compatible provider",
		path: ["base_url"],
	})
	.refine((v) => v.provider === "openai_compatible" || v.api_key.length > 0, {
		message: "api_key is required for this provider",
		path: ["api_key"],
	});
export type AIConfigCreate = z.infer<typeof AIConfigCreateSchema>;

export const AIConfigUpdateSchema = z.object({
	provider: AIProviderSchema.nullable().optional(),
	model_name: z
		.string()
		.nullable()
		.optional()
		.transform((v) => {
			if (v == null) return v;
			const trimmed = v.trim();
			if (!trimmed) throw new Error("model_name must not be empty");
			return trimmed;
		}),
	api_key: z.string().nullable().optional(),
	base_url: z
		.string()
		.nullable()
		.optional()
		.transform((v) => (v == null ? v : validateBaseUrl(v))),
	temperature: z
		.number()
		.nullable()
		.optional()
		.refine(
			(v) => v == null || (v >= 0.0 && v <= 2.0),
			"temperature must be between 0.0 and 2.0",
		),
	max_tokens: z
		.number()
		.int()
		.nullable()
		.optional()
		.refine(
			(v) => v == null || (v >= 256 && v <= 128000),
			"max_tokens must be between 256 and 128000",
		),
	max_concurrency: MaxConcurrencySchema,
	max_queue: MaxQueueSchema,
	is_active: z.boolean().nullable().optional(),
});

export interface AIConfigRow {
	id: number;
	provider: string;
	model_name: string;
	api_key_masked: string;
	base_url: string | null;
	temperature: number;
	max_tokens: number;
	max_concurrency: number | null;
	max_queue: number | null;
	is_active: boolean;
	created_at: Date;
}

/** Field order matches `schemas/ai.py::AIConfigResponse` exactly. */
export function serializeAIConfig(cfg: AIConfigRow) {
	return {
		id: cfg.id,
		provider: cfg.provider,
		model_name: cfg.model_name,
		api_key_masked: cfg.api_key_masked,
		base_url: cfg.base_url,
		temperature: cfg.temperature,
		max_tokens: cfg.max_tokens,
		max_concurrency: cfg.max_concurrency,
		max_queue: cfg.max_queue,
		is_active: cfg.is_active,
		created_at: cfg.created_at.toISOString(),
	};
}
