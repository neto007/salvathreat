/**
 * Real HTTP contract tests for ai_conversations against the live app +
 * shared Postgres database. The chat/tool-calling tests run against the
 * real local LM Studio server (see tests/unit/ai-config.test.ts's header
 * for why: no fake/mocked model, per explicit steering mid-session) and
 * skip themselves (not fail) if that server isn't reachable. Proposal
 * approve/dismiss/approve-all logic is pure DB manipulation — tested
 * deterministically with directly-inserted AIMessage rows, no LLM needed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { encryptApiKey } from "../../src/ai/encryption";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const LOCAL_LLM_BASE_URL = "http://localhost:1234/v1";

let adminToken: string;
let productId: number;
let diagramId: number;
let modelRowId: number;
let localModelId: string | null = null;
// This suite deliberately wipes ai_configs mid-test (it needs a true
// "nothing configured" state to test that code path) on a shared dev DB —
// snapshot whatever was really configured before the suite ran and restore
// it in afterAll, instead of leaving a real admin-configured provider gone.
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

async function readSSE(res: Response): Promise<string[]> {
	const text = await res.text();
	return text.split("\n\n").filter((chunk) => chunk.trim().length > 0);
}

beforeAll(async () => {
	preExistingAiConfigs = await prisma.ai_configs.findMany();

	const loginRes = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});
	({ access_token: adminToken } = (await loginRes.json()) as {
		access_token: string;
	});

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

	const productRes = await authed("/api/products", {
		method: "POST",
		body: JSON.stringify({ name: "bun-test-ai-conv-product" }),
	});
	({ id: productId } = (await productRes.json()) as { id: number });

	const diagramRes = await authed("/api/diagrams", {
		method: "POST",
		body: JSON.stringify({
			name: "bun-test-ai-conv-diagram",
			product_id: productId,
			diagram_data: {
				nodes: [{ id: "n1", data: { label: "Web App", type: "process" } }],
				edges: [],
			},
		}),
	});
	({ id: diagramId } = (await diagramRes.json()) as { id: number });

	const modelRow = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: 1,
			name: "STRIDE model",
			created_by: 1,
		},
	});
	modelRowId = modelRow.id;
});

afterAll(async () => {
	await prisma.ai_messages
		.deleteMany({ where: { ai_conversations: { diagram_id: diagramId } } })
		.catch(() => {});
	await prisma.ai_conversations
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagram_threats
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagram_mitigations
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.models
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagrams
		.deleteMany({ where: { product_id: productId } })
		.catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
	await prisma.ai_configs.deleteMany({}).catch(() => {});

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

describe("conversation CRUD", () => {
	let conversationId: number;

	test("create -> 201", async () => {
		const res = await authed("/api/ai-conversations", {
			method: "POST",
			body: JSON.stringify({ diagram_id: diagramId, title: "bun-test-conv" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			title: string;
			user_id: number;
		};
		expect(body.title).toBe("bun-test-conv");
		conversationId = body.id;
	});

	test("list includes it, filtered by diagram_id", async () => {
		const res = await authed(`/api/ai-conversations?diagram_id=${diagramId}`);
		const body = (await res.json()) as { id: number }[];
		expect(body.some((c) => c.id === conversationId)).toBe(true);
	});

	test("get with messages -> 200, empty messages", async () => {
		const res = await authed(`/api/ai-conversations/${conversationId}`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { messages: unknown[] };
		expect(body.messages).toEqual([]);
	});

	test("get unknown id -> 404", async () => {
		const res = await authed("/api/ai-conversations/999999999");
		expect(res.status).toBe(404);
	});

	test("delete -> 204", async () => {
		const res = await authed(`/api/ai-conversations/${conversationId}`, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
	});
});

describe("analyze-diagram", () => {
	test("without AI configured -> 400", async () => {
		await prisma.ai_configs.deleteMany({});
		const res = await authed("/api/ai-conversations/analyze-diagram", {
			method: "POST",
			body: JSON.stringify({ diagram_id: diagramId }),
		});
		expect(res.status).toBe(400);
	});

	test("with AI configured -> 201 with the canonical prompt", async () => {
		await prisma.ai_configs.create({
			data: {
				provider: "openai_compatible",
				model_name: "x",
				api_key_encrypted: Buffer.from(encryptApiKey("x"), "utf-8"),
				base_url: LOCAL_LLM_BASE_URL,
				is_active: true,
			},
		});
		const res = await authed("/api/ai-conversations/analyze-diagram", {
			method: "POST",
			body: JSON.stringify({ diagram_id: diagramId }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			conversation_id: number;
			diagram_id: number;
			prompt: string;
		};
		expect(body.diagram_id).toBe(diagramId);
		expect(body.prompt).toContain("STRIDE categories");
		await prisma.ai_conversations.delete({
			where: { id: body.conversation_id },
		});
		await prisma.ai_configs.deleteMany({});
	});
});

describe("proposal approve/dismiss/approve-all (deterministic, no LLM)", () => {
	let conversationId: number;
	let messageId: number;

	beforeAll(async () => {
		const conv = await prisma.ai_conversations.create({
			data: { diagram_id: diagramId, user_id: 1, title: "bun-test-proposals" },
		});
		conversationId = conv.id;
		const msg = await prisma.ai_messages.create({
			data: {
				conversation_id: conversationId,
				role: "assistant",
				content: "Here are some findings.",
				proposals: [
					{
						id: "prop_t_test0001",
						type: "threat",
						element_id: "n1",
						element_type: "process",
						threat_id: 1,
						name: "Credential Theft via Phishing",
						description: "",
						category: null,
						model_id: modelRowId,
						reasoning: "test",
						confidence: "high",
						likelihood: null,
						impact: null,
						risk_score: null,
						severity: null,
						status: "pending",
					},
					{
						id: "prop_m_test0002",
						type: "mitigation",
						element_id: "n1",
						element_type: "process",
						mitigation_id: 1,
						name: "Multi-Factor Authentication (MFA)",
						description: "",
						category: null,
						model_id: modelRowId,
						reasoning: "test",
						confidence: "high",
						for_threat_proposal_id: "prop_t_test0001",
						linked_threat_kb_id: 1,
						status: "pending",
					},
				],
			},
		});
		messageId = msg.id;
	});

	test("approve-proposal creates a DiagramThreat", async () => {
		const res = await authed(
			`/api/ai-conversations/${conversationId}/messages/${messageId}/approve-proposal`,
			{
				method: "POST",
				body: JSON.stringify({ proposal_id: "prop_t_test0001" }),
			},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			type: string;
			id: number;
			threat_id: number;
		};
		expect(body.type).toBe("threat");
		expect(body.threat_id).toBe(1);

		const row = await prisma.diagram_threats.findUniqueOrThrow({
			where: { id: body.id },
		});
		expect(row.element_id).toBe("n1");
	});

	test("approving the same proposal twice -> 400", async () => {
		const res = await authed(
			`/api/ai-conversations/${conversationId}/messages/${messageId}/approve-proposal`,
			{
				method: "POST",
				body: JSON.stringify({ proposal_id: "prop_t_test0001" }),
			},
		);
		expect(res.status).toBe(400);
	});

	test("approve-proposal for the linked mitigation binds it to the approved threat", async () => {
		const res = await authed(
			`/api/ai-conversations/${conversationId}/messages/${messageId}/approve-proposal`,
			{
				method: "POST",
				body: JSON.stringify({ proposal_id: "prop_m_test0002" }),
			},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number };
		const row = await prisma.diagram_mitigations.findUniqueOrThrow({
			where: { id: body.id },
		});
		expect(row.threat_id).not.toBeNull();
	});

	test("dismiss-proposal on an unknown id -> 400", async () => {
		const res = await authed(
			`/api/ai-conversations/${conversationId}/messages/${messageId}/dismiss-proposal`,
			{
				method: "POST",
				body: JSON.stringify({ proposal_id: "does-not-exist" }),
			},
		);
		expect(res.status).toBe(400);
	});

	test("approve-all on a fresh message with a create_model proposal resolves model_id for siblings", async () => {
		const conv2 = await prisma.ai_conversations.create({
			data: {
				diagram_id: diagramId,
				user_id: 1,
				title: "bun-test-approve-all",
			},
		});
		const msg2 = await prisma.ai_messages.create({
			data: {
				conversation_id: conv2.id,
				role: "assistant",
				content: "New framework analysis.",
				proposals: [
					{
						id: "prop_mdl_test01",
						type: "create_model",
						element_id: "__model__",
						element_type: "model",
						framework_id: 2,
						framework_name: "PASTA",
						name: "PASTA model",
						reasoning: "x",
						status: "pending",
					},
					{
						id: "prop_t_test0003",
						type: "threat",
						element_id: "n1",
						element_type: "process",
						threat_id: 2,
						name: "Session Hijacking",
						model_id: null,
						pending_model_proposal_id: "prop_mdl_test01",
						reasoning: "x",
						confidence: "medium",
						status: "pending",
					},
				],
			},
		});

		const res = await authed(`/api/ai-conversations/${conv2.id}/approve-all`, {
			method: "POST",
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			created_threats: number;
			created_models: { id: number }[];
			errors: string[];
		};
		expect(body.created_models.length).toBe(1);
		expect(body.created_threats).toBe(1);
		expect(body.errors).toEqual([]);

		const newModelId = body.created_models[0]!.id;
		const createdThreat = await prisma.diagram_threats.findFirstOrThrow({
			where: { diagram_id: diagramId, threat_id: 2 },
		});
		expect(createdThreat.model_id).toBe(newModelId);

		await prisma.diagram_threats.delete({ where: { id: createdThreat.id } });
		await prisma.models.delete({ where: { id: newModelId } });
		await prisma.ai_messages.delete({ where: { id: msg2.id } });
		await prisma.ai_conversations.delete({ where: { id: conv2.id } });
	});
});

describe("chat against a real local model", () => {
	let conversationId: number;

	beforeAll(async () => {
		if (!localModelId) return;
		await prisma.ai_configs.deleteMany({});
		await prisma.ai_configs.create({
			data: {
				provider: "openai_compatible",
				model_name: localModelId,
				api_key_encrypted: Buffer.from(
					encryptApiKey("lm-studio-placeholder"),
					"utf-8",
				),
				base_url: LOCAL_LLM_BASE_URL,
				max_tokens: 1024,
				is_active: true,
			},
		});
		const conv = await prisma.ai_conversations.create({
			data: { diagram_id: diagramId, user_id: 1, title: null },
		});
		conversationId = conv.id;
	});

	afterAll(async () => {
		if (!localModelId) return;
		await prisma.ai_messages
			.deleteMany({ where: { conversation_id: conversationId } })
			.catch(() => {});
		await prisma.ai_conversations
			.delete({ where: { id: conversationId } })
			.catch(() => {});
		await prisma.ai_configs.deleteMany({}).catch(() => {});
	});

	test("a directive message drives a real tool call and streams a real SSE response", async () => {
		if (!localModelId) return; // no local LLM server reachable in this environment — see file header
		const res = await authed(
			`/api/ai-conversations/${conversationId}/messages`,
			{
				method: "POST",
				body: JSON.stringify({
					content:
						"Call the get_available_frameworks tool right now, then just say DONE.",
				}),
			},
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");

		const events = await readSSE(res);
		const parsed = events
			.filter((e) => e.startsWith("data:"))
			.map((e) => JSON.parse(e.slice(5)));

		expect(parsed.some((e) => e.tool_call === "get_available_frameworks")).toBe(
			true,
		);
		const doneEvent = parsed.find((e) => e.done === true);
		expect(doneEvent).toBeDefined();
		expect(doneEvent.message.role).toBe("assistant");

		const messages = await prisma.ai_messages.findMany({
			where: { conversation_id: conversationId },
		});
		expect(messages.some((m) => m.role === "user")).toBe(true);
		expect(messages.some((m) => m.role === "assistant")).toBe(true);
	}, 60_000);

	test("classify-elements returns a real classification for each element", async () => {
		if (!localModelId) return;
		const res = await authed("/api/ai-conversations/classify-elements", {
			method: "POST",
			body: JSON.stringify({
				elements: [
					{ id: "e1", label: "PostgreSQL Database", style: "shape=cylinder3" },
					{ id: "e2", label: "Web API", style: "" },
				],
			}),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: string; suggested_type: string }[];
		expect(body.length).toBe(2);
		for (const item of body) {
			expect(["process", "datastore", "external", "boundary"]).toContain(
				item.suggested_type,
			);
		}
	}, 30_000);

	test("empty elements list -> 200 empty array without calling the model", async () => {
		const res = await authed("/api/ai-conversations/classify-elements", {
			method: "POST",
			body: JSON.stringify({ elements: [] }),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});
});
