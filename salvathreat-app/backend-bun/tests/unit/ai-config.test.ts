/**
 * Real HTTP contract tests for ai_config, against the live app + shared
 * Postgres database, PLUS a genuine end-to-end run of `POST /ai-config/test`
 * against a real local LM Studio server (http://localhost:1234/v1) via the
 * Pi SDK — not a fake/mocked model. If that server isn't reachable in the
 * environment running this suite, the live-model test skips itself (does
 * not fail the run) rather than pretending a mock proves anything about the
 * real integration.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
} from "bun:test";
import { decryptApiKey } from "../../src/ai/encryption";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const LOCAL_LLM_BASE_URL = "http://localhost:1234/v1";

let adminToken: string;
let localModelId: string | null = null;
// This suite's tests assume a clean slate (e.g. "GET with no config -> 200
// null"), so it needs the table genuinely empty during the run — but
// `deleteMany({})` with no filter previously discarded whatever a real
// admin had configured on this shared dev DB, permanently. Snapshot it here
// and recreate it in afterAll instead.
let preExistingAiConfigs: Awaited<
	ReturnType<typeof prisma.ai_configs.findMany>
> = [];

async function authed(path: string, init: RequestInit = {}) {
	return app.request(path, {
		...init,
		headers: {
			...(init.headers ?? {}),
			authorization: `Bearer ${adminToken}`,
			"content-type": "application/json",
		},
	});
}

async function login() {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

beforeAll(async () => {
	adminToken = await login();
	preExistingAiConfigs = await prisma.ai_configs.findMany();
	await prisma.ai_configs.deleteMany({});

	try {
		const res = await fetch(`${LOCAL_LLM_BASE_URL}/models`, {
			signal: AbortSignal.timeout(1500),
		});
		if (res.ok) {
			const body = (await res.json()) as { data?: { id: string }[] };
			localModelId = body.data?.[0]?.id ?? null;
		}
	} catch {
		localModelId = null;
	}
});

afterEach(async () => {
	await prisma.ai_configs.deleteMany({});
});

afterAll(async () => {
	await prisma.ai_configs.deleteMany({});
	for (const cfg of preExistingAiConfigs) {
		await prisma.ai_configs
			.create({
				data: {
					provider: cfg.provider,
					model_name: cfg.model_name,
					api_key_encrypted: cfg.api_key_encrypted,
					base_url: cfg.base_url,
					temperature: cfg.temperature,
					max_tokens: cfg.max_tokens,
					is_active: cfg.is_active,
					created_by: cfg.created_by,
				},
			})
			.catch(() => {});
	}
});

describe("CRUD", () => {
	test("GET with no config -> 200 null", async () => {
		const res = await authed("/api/ai-config");
		expect(res.status).toBe(200);
		expect(await res.json()).toBeNull();
	});

	test("POST creates a config, masks the key, applies defaults", async () => {
		const res = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai",
				model_name: "gpt-4o",
				api_key: "sk-1234567890abcdef",
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			api_key_masked: string;
			temperature: number;
			max_tokens: number;
			is_active: boolean;
		};
		expect(body.api_key_masked).toBe("sk-123...****");
		expect(body.temperature).toBe(0.3);
		expect(body.max_tokens).toBe(4096);
		expect(body.is_active).toBe(true);

		const row = await prisma.ai_configs.findUniqueOrThrow({
			where: { id: body.id },
		});
		expect(
			decryptApiKey(Buffer.from(row.api_key_encrypted).toString("utf-8")),
		).toBe("sk-1234567890abcdef");
	});

	test("POST/PUT round-trip admission limits; blank means provider default (null)", async () => {
		const created = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai_compatible",
				model_name: "local-model",
				api_key: "lm-studio",
				base_url: "http://localhost:1234/v1",
				max_concurrency: 2,
				max_queue: 5,
			}),
		});
		expect(created.status).toBe(201);
		const body = (await created.json()) as {
			id: number;
			max_concurrency: number | null;
			max_queue: number | null;
		};
		expect(body.max_concurrency).toBe(2);
		expect(body.max_queue).toBe(5);

		// Clearing the fields in Settings sends null -> stored as NULL (auto).
		const cleared = await authed(`/api/ai-config/${body.id}`, {
			method: "PUT",
			body: JSON.stringify({ max_concurrency: null, max_queue: null }),
		});
		expect(cleared.status).toBe(200);
		const clearedBody = (await cleared.json()) as {
			max_concurrency: number | null;
			max_queue: number | null;
		};
		expect(clearedBody.max_concurrency).toBeNull();
		expect(clearedBody.max_queue).toBeNull();

		// Omitted entirely on create -> null too.
		const plain = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai",
				model_name: "gpt-4o",
				api_key: "sk-1234567890abcdef",
			}),
		});
		expect(
			((await plain.json()) as { max_concurrency: unknown }).max_concurrency,
		).toBeNull();
	});

	test("out-of-range admission limits -> 422", async () => {
		for (const bad of [
			{ max_concurrency: 0 },
			{ max_concurrency: 33 },
			{ max_queue: -1 },
			{ max_queue: 51 },
		]) {
			const res = await authed("/api/ai-config", {
				method: "POST",
				body: JSON.stringify({
					provider: "openai",
					model_name: "gpt-4o",
					api_key: "sk-1234567890abcdef",
					...bad,
				}),
			});
			expect(res.status).toBe(422);
		}
	});

	test("openai_compatible without api_key -> 201 (local servers need none); cloud provider without one -> 422", async () => {
		const local = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai_compatible",
				model_name: "local-model",
				base_url: "http://localhost:1234/v1",
			}),
		});
		expect(local.status).toBe(201);
		const body = (await local.json()) as { id: number; api_key_masked: string };
		expect(body.api_key_masked).toBe("****");
		const row = await prisma.ai_configs.findUniqueOrThrow({
			where: { id: body.id },
		});
		expect(
			decryptApiKey(Buffer.from(row.api_key_encrypted).toString("utf-8")),
		).toBe("");

		const cloud = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({ provider: "openai", model_name: "gpt-4o" }),
		});
		expect(cloud.status).toBe(422);
	});

	test("openrouter without base_url -> 201 (defaults to OpenRouter's endpoint at use-time, not required here)", async () => {
		const res = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openrouter",
				model_name: "anthropic/claude-3.5-sonnet",
				api_key: "sk-or-v1-1234567890abcdef",
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			base_url: string | null;
			provider: string;
		};
		expect(body.provider).toBe("openrouter");
		expect(body.base_url).toBeNull();
	});

	test("openrouter without api_key -> 422 (unlike openai_compatible, it always needs a real key)", async () => {
		const res = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openrouter",
				model_name: "anthropic/claude-3.5-sonnet",
			}),
		});
		expect(res.status).toBe(422);
	});

	test("openrouter accepts an explicit base_url override (e.g. a compatible proxy in front of it)", async () => {
		const res = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openrouter",
				model_name: "anthropic/claude-3.5-sonnet",
				api_key: "sk-or-v1-1234567890abcdef",
				base_url: "https://my-openrouter-proxy.example.com/v1",
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { base_url: string | null };
		expect(body.base_url).toBe("https://my-openrouter-proxy.example.com/v1");
	});

	test("openai_compatible without base_url -> 422", async () => {
		const res = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai_compatible",
				model_name: "local-model",
				api_key: "x",
			}),
		});
		expect(res.status).toBe(422);
	});

	test("creating a second config deactivates the first", async () => {
		const first = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai",
				model_name: "gpt-4o",
				api_key: "sk-first-key-value",
			}),
		});
		const { id: firstId } = (await first.json()) as { id: number };

		const second = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "anthropic",
				model_name: "claude-opus-4-5",
				api_key: "sk-second-key",
			}),
		});
		expect(second.status).toBe(201);

		const getRes = await authed("/api/ai-config");
		const active = (await getRes.json()) as { model_name: string };
		expect(active.model_name).toBe("claude-opus-4-5");

		const firstRow = await prisma.ai_configs.findUniqueOrThrow({
			where: { id: firstId },
		});
		expect(firstRow.is_active).toBe(false);
	});

	test("PUT updates fields, api_key re-encrypts", async () => {
		const created = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai",
				model_name: "gpt-4o",
				api_key: "sk-original-key-1",
			}),
		});
		const { id } = (await created.json()) as { id: number };

		const res = await authed(`/api/ai-config/${id}`, {
			method: "PUT",
			body: JSON.stringify({ temperature: 1.2, api_key: "sk-rotated-key-2" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { temperature: number };
		expect(body.temperature).toBe(1.2);

		const row = await prisma.ai_configs.findUniqueOrThrow({ where: { id } });
		expect(
			decryptApiKey(Buffer.from(row.api_key_encrypted).toString("utf-8")),
		).toBe("sk-rotated-key-2");
	});

	test("PUT unknown id -> 404", async () => {
		const res = await authed("/api/ai-config/999999", {
			method: "PUT",
			body: JSON.stringify({ temperature: 1.0 }),
		});
		expect(res.status).toBe(404);
	});

	test("DELETE removes the config", async () => {
		const created = await authed("/api/ai-config", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai",
				model_name: "gpt-4o",
				api_key: "sk-to-delete-1",
			}),
		});
		const { id } = (await created.json()) as { id: number };
		const del = await authed(`/api/ai-config/${id}`, { method: "DELETE" });
		expect(del.status).toBe(204);
		expect(await prisma.ai_configs.findUnique({ where: { id } })).toBeNull();
	});

	// NOT "with no messages -> zeros": token-stats aggregates over the WHOLE
	// `ai_messages` table (see the router), and this suite runs against the
	// shared dev Postgres, not a per-run-empty database — other suites (and
	// live-model runs) leave real assistant messages with real token counts
	// behind. Asserting an absolute zero was only ever true by accident of
	// running against a freshly-seeded DB; it broke for real the first time
	// anything else in this database had ever talked to a model. Assert the
	// DELTA a freshly-created message contributes instead — that's the actual
	// aggregation behavior this endpoint exists to get right, and it holds
	// regardless of whatever else is already in the table.
	test("token-stats reflects a newly created assistant message's token counts", async () => {
		type TokenStats = {
			total_tokens: number;
			input_tokens: number;
			output_tokens: number;
			message_count: number;
			per_model: {
				provider: string | null;
				model_name: string | null;
				total_tokens: number;
				message_count: number;
			}[];
		};
		const baseline = (await (
			await authed("/api/ai-config/token-stats")
		).json()) as TokenStats;

		const product = await prisma.products.create({
			data: {
				name: "bun-test-token-stats-product",
				users: { connect: { id: 1 } },
			},
		});
		const diagram = await prisma.diagrams.create({
			data: {
				name: "bun-test-token-stats-diagram",
				products: { connect: { id: product.id } },
				users: { connect: { id: 1 } },
				diagram_data: { nodes: [], edges: [] },
			},
		});
		const conv = await prisma.ai_conversations.create({
			data: { diagram_id: diagram.id, user_id: 1, title: "token-stats-test" },
		});
		// A provider/model name unique to this test, so the per_model
		// assertion below can't collide with real data already in the table.
		const PROVIDER = "bun-test-token-stats-provider";
		const MODEL_NAME = "bun-test-token-stats-model";
		try {
			await prisma.ai_messages.create({
				data: {
					conversation_id: conv.id,
					role: "assistant",
					content: "test",
					input_tokens: 111,
					output_tokens: 222,
					token_count: 333,
					ai_provider: PROVIDER,
					ai_model_name: MODEL_NAME,
				},
			});

			const res = await authed("/api/ai-config/token-stats");
			expect(res.status).toBe(200);
			const after = (await res.json()) as TokenStats;

			expect(after.total_tokens).toBe(baseline.total_tokens + 333);
			expect(after.input_tokens).toBe(baseline.input_tokens + 111);
			expect(after.output_tokens).toBe(baseline.output_tokens + 222);
			expect(after.message_count).toBe(baseline.message_count + 1);

			const perModel = after.per_model.find(
				(m) => m.provider === PROVIDER && m.model_name === MODEL_NAME,
			);
			expect(perModel?.total_tokens).toBe(333);
			expect(perModel?.message_count).toBe(1);
		} finally {
			await prisma.ai_messages
				.deleteMany({ where: { conversation_id: conv.id } })
				.catch(() => {});
			await prisma.ai_conversations
				.delete({ where: { id: conv.id } })
				.catch(() => {});
			await prisma.diagrams
				.delete({ where: { id: diagram.id } })
				.catch(() => {});
			await prisma.products
				.delete({ where: { id: product.id } })
				.catch(() => {});
		}
	});
});

describe("/test against a real model", () => {
	test("openai_compatible pointed at a real local LM Studio server returns ok:true with real model output", async () => {
		if (!localModelId) {
			// No local LLM server reachable in this environment — this is a real
			// end-to-end check, not something to fake. See file header.
			return;
		}
		const res = await authed("/api/ai-config/test", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai_compatible",
				model_name: localModelId,
				api_key: "lm-studio-placeholder",
				base_url: LOCAL_LLM_BASE_URL,
				max_tokens: 256,
			}),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { ok: boolean; response: string };
		expect(body.ok).toBe(true);
		expect(body.response.length).toBeGreaterThan(0);
	}, 30_000);

	test("openai_compatible pointed at an unreachable server -> 422 Connection failed", async () => {
		const res = await authed("/api/ai-config/test", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai_compatible",
				model_name: "whatever",
				api_key: "x",
				base_url: "http://localhost:1/v1",
			}),
		});
		expect(res.status).toBe(422);
		const body = (await res.json()) as { detail: string };
		expect(body.detail).toContain("Connection failed");
	});

	test("openai_compatible with a model the server doesn't announce -> 422", async () => {
		if (!localModelId) return;
		const res = await authed("/api/ai-config/test", {
			method: "POST",
			body: JSON.stringify({
				provider: "openai_compatible",
				model_name: "definitely-not-a-real-model-id",
				api_key: "x",
				base_url: LOCAL_LLM_BASE_URL,
			}),
		});
		expect(res.status).toBe(422);
	});
});
