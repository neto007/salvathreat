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
						// A real PASTA-framework id (43), matching the PASTA model
						// this proposal targets — the approval-time framework guard
						// added alongside this fix would otherwise (correctly)
						// refuse threat_id 2, which is actually a STRIDE entry.
						threat_id: 43,
						name: "API Key Exposure in Client-Side Code",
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
			where: { diagram_id: diagramId, threat_id: 43 },
		});
		expect(createdThreat.model_id).toBe(newModelId);

		await prisma.diagram_threats.delete({ where: { id: createdThreat.id } });
		await prisma.models.delete({ where: { id: newModelId } });
		await prisma.ai_messages.delete({ where: { id: msg2.id } });
		await prisma.ai_conversations.delete({ where: { id: conv2.id } });
	});

	test("approve-all on a message with SEVERAL pending proposals marks every one approved, not just the last", async () => {
		// Regression test for a live incident: a message with many pending
		// proposals (the normal shape after a whole-diagram analysis) only
		// ended up with its LAST-processed proposal's status actually
		// persisted as "approved" — every earlier one in the same message
		// silently reverted to "pending" in the DB, because each iteration
		// re-derived its own-message proposal patch from a stale snapshot
		// captured once at the top of the outer loop, clobbering whatever an
		// earlier iteration in the SAME message had just written. On reload,
		// those proposals looked untouched, inviting a repeat "Approve All"
		// that re-created rows for everything already inserted the first
		// time — several thousand duplicate `diagram_threats` rows on one
		// real diagram.
		const conv3 = await prisma.ai_conversations.create({
			data: {
				diagram_id: diagramId,
				user_id: 1,
				title: "bun-test-approve-all-many",
			},
		});
		// Own element id — the file's very first test ("approve-proposal
		// creates a DiagramThreat") permanently attaches threat_id=1 to the
		// shared "n1" and never cleans it up (deliberately, later tests in
		// this file build on it), so reusing "n1" here would make this
		// test's counts depend on file-wide test order/leftovers.
		const el = "several-props-el";
		const msg3 = await prisma.ai_messages.create({
			data: {
				conversation_id: conv3.id,
				role: "assistant",
				content: "Many findings.",
				proposals: [1, 2, 3].map((threatId) => ({
					id: `prop_t_many_${threatId}`,
					type: "threat",
					element_id: el,
					element_type: "process",
					threat_id: threatId,
					name: `Threat #${threatId}`,
					model_id: modelRowId,
					reasoning: "x",
					confidence: "medium",
					status: "pending",
				})),
			},
		});

		const res = await authed(`/api/ai-conversations/${conv3.id}/approve-all`, {
			method: "POST",
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			created_threats: number;
			errors: string[];
		};
		expect(body.errors).toEqual([]);
		expect(body.created_threats).toBe(3);

		const reloaded = await prisma.ai_messages.findUniqueOrThrow({
			where: { id: msg3.id },
		});
		const statuses = (
			reloaded.proposals as unknown as { id: string; status: string }[]
		).map((p) => p.status);
		expect(statuses).toEqual(["approved", "approved", "approved"]);

		const createdRows = await prisma.diagram_threats.findMany({
			where: {
				diagram_id: diagramId,
				element_id: el,
				threat_id: { in: [1, 2, 3] },
			},
		});
		expect(createdRows).toHaveLength(3);

		// Calling Approve All again on the same (now all-"approved") message
		// must be a no-op — no new rows, no duplicates.
		const res2 = await authed(`/api/ai-conversations/${conv3.id}/approve-all`, {
			method: "POST",
		});
		expect(res2.status).toBe(200);
		const body2 = (await res2.json()) as { created_threats: number };
		expect(body2.created_threats).toBe(0);
		const rowsAfterRetry = await prisma.diagram_threats.findMany({
			where: {
				diagram_id: diagramId,
				element_id: el,
				threat_id: { in: [1, 2, 3] },
			},
		});
		expect(rowsAfterRetry).toHaveLength(3);

		await prisma.diagram_threats.deleteMany({
			where: { id: { in: createdRows.map((r) => r.id) } },
		});
		await prisma.ai_messages.delete({ where: { id: msg3.id } });
		await prisma.ai_conversations.delete({ where: { id: conv3.id } });
	});

	test("re-approving a proposal whose DB row already exists (idempotency guard) returns the existing row instead of duplicating it", async () => {
		// Covers the case the loop-level fix above doesn't: a genuinely
		// pending proposal whose diagram_threats row was already created by
		// some earlier, separate approval (e.g. a second "Approve All" click
		// before the fix above existed, or any future duplicate submission).
		const conv4 = await prisma.ai_conversations.create({
			data: {
				diagram_id: diagramId,
				user_id: 1,
				title: "bun-test-approve-idempotent",
			},
		});
		const existing = await prisma.diagram_threats.create({
			data: {
				diagram_id: diagramId,
				model_id: modelRowId,
				threat_id: 4,
				element_id: "n1",
				element_type: "process",
				status: "identified",
			},
		});
		const msg4 = await prisma.ai_messages.create({
			data: {
				conversation_id: conv4.id,
				role: "assistant",
				content: "Already-present finding.",
				proposals: [
					{
						id: "prop_t_dupe",
						type: "threat",
						element_id: "n1",
						element_type: "process",
						threat_id: 4,
						name: "Threat #4",
						model_id: modelRowId,
						reasoning: "x",
						confidence: "medium",
						status: "pending",
					},
				],
			},
		});

		const res = await authed(
			`/api/ai-conversations/${conv4.id}/messages/${msg4.id}/approve-proposal`,
			{ method: "POST", body: JSON.stringify({ proposal_id: "prop_t_dupe" }) },
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: number; created: boolean };
		expect(body.id).toBe(existing.id); // reused the existing row, not a new one
		expect(body.created).toBe(false);

		const rows = await prisma.diagram_threats.findMany({
			where: { diagram_id: diagramId, element_id: "n1", threat_id: 4 },
		});
		expect(rows).toHaveLength(1);

		await prisma.diagram_threats.delete({ where: { id: existing.id } });
		await prisma.ai_messages.delete({ where: { id: msg4.id } });
		await prisma.ai_conversations.delete({ where: { id: conv4.id } });
	});

	test("approving a threat/mitigation from a different framework than the model is refused, even for a proposal stored before this guard existed", async () => {
		// `proposeThreat`/`proposeThreatsBatch` already refuse to CREATE a
		// proposal with a wrong-framework threat_id — but that only protects
		// proposals made through them. This one is inserted directly into
		// `ai_messages.proposals`, simulating exactly what a proposal from
		// BEFORE that guard existed (or from any other path) looks like:
		// already sitting there with a mismatched id, pending approval. The
		// approval step itself is what must catch it. Observed live: an OWASP
		// Top 10 "SQL Injection" entry, from a Component-Library-curated set
		// (not framework-scoped), ended up saved into a STRIDE model.
		const otherThreat = await prisma.threats.findFirstOrThrow({
			where: { framework_id: { not: 1 }, is_custom: false },
		});
		const otherMitigation = await prisma.mitigations.findFirstOrThrow({
			where: { framework_id: { not: 1 }, is_custom: false },
		});
		const conv6 = await prisma.ai_conversations.create({
			data: {
				diagram_id: diagramId,
				user_id: 1,
				title: "bun-test-approve-wrong-framework",
			},
		});
		const msg6 = await prisma.ai_messages.create({
			data: {
				conversation_id: conv6.id,
				role: "assistant",
				content: "Stale, pre-guard proposals.",
				proposals: [
					{
						id: "prop_t_wrong_fw",
						type: "threat",
						element_id: "wrong-fw-el",
						element_type: "process",
						threat_id: otherThreat.id,
						name: otherThreat.name,
						model_id: modelRowId, // STRIDE
						reasoning: "x",
						confidence: "medium",
						status: "pending",
					},
					{
						id: "prop_m_wrong_fw",
						type: "mitigation",
						element_id: "wrong-fw-el",
						element_type: "process",
						mitigation_id: otherMitigation.id,
						name: otherMitigation.name,
						model_id: modelRowId, // STRIDE
						reasoning: "x",
						confidence: "medium",
						status: "pending",
					},
				],
			},
		});

		try {
			const threatRes = await authed(
				`/api/ai-conversations/${conv6.id}/messages/${msg6.id}/approve-proposal`,
				{
					method: "POST",
					body: JSON.stringify({ proposal_id: "prop_t_wrong_fw" }),
				},
			);
			expect(threatRes.status).toBe(400);

			const mitRes = await authed(
				`/api/ai-conversations/${conv6.id}/messages/${msg6.id}/approve-proposal`,
				{
					method: "POST",
					body: JSON.stringify({ proposal_id: "prop_m_wrong_fw" }),
				},
			);
			expect(mitRes.status).toBe(400);

			expect(
				await prisma.diagram_threats.count({
					where: { diagram_id: diagramId, element_id: "wrong-fw-el" },
				}),
			).toBe(0);
			expect(
				await prisma.diagram_mitigations.count({
					where: { diagram_id: diagramId, element_id: "wrong-fw-el" },
				}),
			).toBe(0);

			// approve-all must skip both cleanly too — reported as errors, not
			// silently marked approved, and definitely not inserted.
			const allRes = await authed(
				`/api/ai-conversations/${conv6.id}/approve-all`,
				{
					method: "POST",
				},
			);
			expect(allRes.status).toBe(200);
			const allBody = (await allRes.json()) as {
				created_threats: number;
				created_mitigations: number;
				errors: string[];
			};
			expect(allBody.created_threats).toBe(0);
			expect(allBody.created_mitigations).toBe(0);
			expect(allBody.errors.length).toBe(2);
		} finally {
			await prisma.ai_messages.delete({ where: { id: msg6.id } });
			await prisma.ai_conversations.delete({ where: { id: conv6.id } });
		}
	});

	test('approve-all\'s "X added" counts only genuine new rows, not proposals that reused an existing one', async () => {
		// The exact live-incident shape: the JSON still says "pending" (as it
		// would for anyone who hit the bug before this fix shipped), but the
		// diagram_threats row already exists from an earlier, already-counted
		// approval. Before this fix, the toast would claim it as "added"
		// again every time — technically true of the JSON patch, misleading
		// about the actual database change.
		const conv5 = await prisma.ai_conversations.create({
			data: {
				diagram_id: diagramId,
				user_id: 1,
				title: "bun-test-approve-all-recount",
			},
		});
		const el = "recount-el";
		const preExisting = await prisma.diagram_threats.create({
			data: {
				diagram_id: diagramId,
				model_id: modelRowId,
				threat_id: 5,
				element_id: el,
				element_type: "process",
				status: "identified",
			},
		});
		const msg5 = await prisma.ai_messages.create({
			data: {
				conversation_id: conv5.id,
				role: "assistant",
				content: "Mixed new/already-present findings.",
				proposals: [
					{
						id: "prop_t_recount_new",
						type: "threat",
						element_id: el,
						element_type: "process",
						threat_id: 1,
						name: "Threat #1",
						model_id: modelRowId,
						reasoning: "x",
						confidence: "medium",
						status: "pending",
					},
					{
						id: "prop_t_recount_existing",
						type: "threat",
						element_id: el,
						element_type: "process",
						threat_id: 5,
						name: "Threat #5",
						model_id: modelRowId,
						reasoning: "x",
						confidence: "medium",
						status: "pending", // stale — a diagram_threats row for this already exists
					},
				],
			},
		});

		const res = await authed(`/api/ai-conversations/${conv5.id}/approve-all`, {
			method: "POST",
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			created_threats: number;
			errors: string[];
		};
		expect(body.errors).toEqual([]);
		expect(body.created_threats).toBe(1); // only threat_id 1 was genuinely new

		const rows = await prisma.diagram_threats.findMany({
			where: {
				diagram_id: diagramId,
				element_id: el,
				threat_id: { in: [1, 5] },
			},
		});
		expect(rows).toHaveLength(2); // one pre-existing + one newly created, no duplicate of #5

		await prisma.diagram_threats.deleteMany({
			where: { id: { in: rows.map((r) => r.id) } },
		});
		await prisma.ai_messages.delete({ where: { id: msg5.id } });
		await prisma.ai_conversations.delete({ where: { id: conv5.id } });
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
