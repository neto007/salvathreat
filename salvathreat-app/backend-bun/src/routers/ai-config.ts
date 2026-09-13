/** Port of `backend/app/routers/ai_config.py`. */
import { Hono } from "hono";
import { decryptApiKey, encryptApiKey, maskApiKey } from "../ai/encryption";
import { resolveRuntimeAndModel } from "../ai/pi-runtime";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { requireAdmin } from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import type { AIConfigRow } from "../schemas/ai-config";
import {
	AIConfigCreateSchema,
	AIConfigUpdateSchema,
	serializeAIConfig,
} from "../schemas/ai-config";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const aiConfigRouter = new Hono<AppEnv>();
aiConfigRouter.use("*", requireAuth);

/** Defaults Prisma can't see because they're SQLAlchemy client-side `default=`, not `server_default=` — see docs/bun-migration-findings.md #3/#21. Must match `AIConfigCreateSchema`'s `temperature` default. */
const DEFAULT_TEMPERATURE = 0.3;
const DEFAULT_MAX_TOKENS = 4096;

function toResponseRow(cfg: {
	id: number;
	provider: string;
	model_name: string;
	api_key_encrypted: Uint8Array;
	base_url: string | null;
	temperature: number | null;
	max_tokens: number | null;
	max_concurrency: number | null;
	max_queue: number | null;
	is_active: boolean | null;
	created_at: Date | null;
}): AIConfigRow {
	const plaintext = decryptApiKey(
		Buffer.from(cfg.api_key_encrypted).toString("utf-8"),
	);
	return {
		id: cfg.id,
		provider: cfg.provider,
		model_name: cfg.model_name,
		api_key_masked: maskApiKey(plaintext),
		base_url: cfg.base_url,
		temperature: cfg.temperature ?? DEFAULT_TEMPERATURE,
		max_tokens: cfg.max_tokens ?? DEFAULT_MAX_TOKENS,
		max_concurrency: cfg.max_concurrency,
		max_queue: cfg.max_queue,
		is_active: cfg.is_active ?? true,
		created_at: cfg.created_at ?? new Date(),
	};
}

aiConfigRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const cfg = await prisma.ai_configs.findFirst({ where: { is_active: true } });
	if (!cfg) return c.json(null); // FastAPI's `AIConfigResponse | None` -> JSON `null`
	return c.json(serializeAIConfig(toResponseRow(cfg)));
});

aiConfigRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const body = await parseJsonBody(c, AIConfigCreateSchema);

	const cfg = await prisma.$transaction(async (tx) => {
		await tx.ai_configs.updateMany({
			where: { is_active: true },
			data: { is_active: false },
		});
		return tx.ai_configs.create({
			data: {
				provider: body.provider,
				model_name: body.model_name,
				api_key_encrypted: Buffer.from(encryptApiKey(body.api_key), "utf-8"),
				base_url: body.base_url ?? null,
				temperature: body.temperature,
				max_tokens: body.max_tokens,
				max_concurrency: body.max_concurrency ?? null,
				max_queue: body.max_queue ?? null,
				is_active: true,
				created_by: user.id,
			},
		});
	});

	return c.json(serializeAIConfig(toResponseRow(cfg)), 201);
});

aiConfigRouter.put("/:configId", async (c) => {
	const configId = Number(c.req.param("configId"));
	const user = getCurrentUser(c);
	requireAdmin(user);

	const existing = await prisma.ai_configs.findUnique({
		where: { id: configId },
	});
	if (!existing) {
		throw new HttpError(404, "AI config not found");
	}

	const { data: body, raw } = await parseJsonBodyWithRaw(
		c,
		AIConfigUpdateSchema,
	);

	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];
	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (!(key in body)) continue;
		if (key === "api_key") {
			data.api_key_encrypted = Buffer.from(
				encryptApiKey((body as { api_key: string }).api_key),
				"utf-8",
			);
		} else {
			data[key] = (body as Record<string, unknown>)[key];
		}
	}

	const updated = await prisma.ai_configs.update({
		where: { id: configId },
		data,
	});
	return c.json(serializeAIConfig(toResponseRow(updated)));
});

aiConfigRouter.post("/test", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const body = await parseJsonBody(c, AIConfigCreateSchema);

	// Resolve the API key — if the sentinel is sent, fall back to the stored active config key.
	const SENTINEL = "____keep____";
	let apiKeyEncryptedBytes: Buffer;
	if (body.api_key === SENTINEL) {
		const stored = await prisma.ai_configs.findFirst({
			where: { is_active: true },
		});
		if (stored) {
			apiKeyEncryptedBytes = Buffer.from(stored.api_key_encrypted);
		} else if (body.provider === "openai_compatible") {
			apiKeyEncryptedBytes = Buffer.from(encryptApiKey(""), "utf-8");
		} else {
			throw new HttpError(
				422,
				"No saved API key found. Please enter the API key to test.",
			);
		}
	} else {
		apiKeyEncryptedBytes = Buffer.from(encryptApiKey(body.api_key), "utf-8");
	}

	try {
		// enable_tools=False equivalent: this call validates connectivity, credentials,
		// and model availability only — not tool-calling schema compatibility (Azure
		// OpenAI / LiteLLM gateways may reject the tool schemas; see finding #5's family).
		const { runtime, model } = await resolveRuntimeAndModel({
			provider: body.provider,
			model_name: body.model_name,
			api_key_encrypted: apiKeyEncryptedBytes,
			base_url: body.base_url ?? null,
			max_tokens: Math.min(body.max_tokens, 256),
		});

		const result = await runtime.completeSimple(model, {
			messages: [
				{
					role: "user",
					content: "Reply with exactly: OK",
					timestamp: Date.now(),
				},
			],
		});
		const text = result.content
			.filter(
				(block): block is { type: "text"; text: string } =>
					block.type === "text",
			)
			.map((block) => block.text)
			.join("");

		return c.json({ ok: true, response: text.slice(0, 200) });
	} catch (exc) {
		const message = exc instanceof Error ? exc.message : String(exc);
		throw new HttpError(422, `Connection failed: ${message}`);
	}
});

aiConfigRouter.get("/token-stats", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);

	const totals = await prisma.ai_messages.aggregate({
		where: { role: "assistant" },
		_sum: { input_tokens: true, output_tokens: true, token_count: true },
		_count: { id: true },
	});

	const conversationCount = await prisma.ai_conversations.count();

	const perModelRows = await prisma.ai_messages.groupBy({
		by: ["ai_provider", "ai_model_name"],
		where: { role: "assistant", ai_model_name: { not: null } },
		_sum: { input_tokens: true, output_tokens: true, token_count: true },
		_count: { id: true },
	});
	perModelRows.sort(
		(a, b) => (b._sum.token_count ?? 0) - (a._sum.token_count ?? 0),
	);

	const activeConfig = await prisma.ai_configs.findFirst({
		where: { is_active: true },
	});

	return c.json({
		input_tokens: totals._sum.input_tokens ?? 0,
		output_tokens: totals._sum.output_tokens ?? 0,
		total_tokens: totals._sum.token_count ?? 0,
		message_count: totals._count.id,
		conversation_count: conversationCount,
		provider: activeConfig?.provider ?? null,
		model_name: activeConfig?.model_name ?? null,
		per_model: perModelRows.map((r) => ({
			provider: r.ai_provider,
			model_name: r.ai_model_name,
			input_tokens: r._sum.input_tokens ?? 0,
			output_tokens: r._sum.output_tokens ?? 0,
			total_tokens: r._sum.token_count ?? 0,
			message_count: r._count.id,
		})),
	});
});

aiConfigRouter.delete("/:configId", async (c) => {
	const configId = Number(c.req.param("configId"));
	const user = getCurrentUser(c);
	requireAdmin(user);

	const existing = await prisma.ai_configs.findUnique({
		where: { id: configId },
	});
	if (!existing) {
		throw new HttpError(404, "AI config not found");
	}

	await prisma.ai_configs.delete({ where: { id: configId } });
	return c.body(null, 204);
});
