/**
 * End-to-end tests for AI generation admission control on the real chat
 * route (`POST /ai-conversations/:id/messages`), against the live app and
 * shared Postgres, with a fake OpenAI-compatible server standing in for LM
 * Studio. The fake HOLDS every completion until the test releases it, which
 * is what makes "two requests, one model" observable and deterministic:
 * the second request must wait (and be told it's waiting), a third must be
 * refused when the queue is full, and a client that disconnects must free
 * its slot and leave no half-conversation behind.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
} from "bun:test";
import { generationGate } from "../../src/ai/generation-gate";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const FAKE_MODEL = "fake-held-model";

let token: string;
let productId: number;
let diagramId: number;
let conversationId: number;
let preExistingAiConfigs: Awaited<
	ReturnType<typeof prisma.ai_configs.findMany>
> = [];
let aiConfigId: number;

// ── Fake OpenAI-compatible server ─────────────────────────────────────────
// Each /chat/completions request parks on a resolver until released by the
// test (or until the backend aborts the request, which is itself asserted).
type Held = { release: () => void; aborted: boolean };
const held: Held[] = [];
let completionsStarted = 0;
let inFlight = 0;
let maxInFlight = 0;
// When > 0, the NEXT /v1/chat/completions request(s) fail immediately with a
// 400 instead of holding — simulates a real provider-side rejection (e.g.
// the context-size-exceeded error a live analysis actually hit) without a
// timing race against the held-completion mechanism above.
let forceErrorResponses = 0;

function sseBody(text: string): string {
	const chunk = (delta: object, finish: string | null, usage?: object) =>
		`data: ${JSON.stringify({
			id: "c1",
			object: "chat.completion.chunk",
			created: 1,
			model: FAKE_MODEL,
			choices: [{ index: 0, delta, finish_reason: finish }],
			...(usage ? { usage } : {}),
		})}\n\n`;
	return (
		chunk({ role: "assistant", content: text }, null) +
		chunk({}, "stop", {
			prompt_tokens: 5,
			completion_tokens: 1,
			total_tokens: 6,
		}) +
		"data: [DONE]\n\n"
	);
}

const fakeServer = Bun.serve({
	port: 0,
	async fetch(req) {
		const { pathname } = new URL(req.url);
		if (pathname === "/v1/models") {
			return Response.json({
				object: "list",
				data: [{ id: FAKE_MODEL, object: "model" }],
			});
		}
		if (pathname === "/v1/chat/completions") {
			completionsStarted++;
			if (forceErrorResponses > 0) {
				forceErrorResponses--;
				return Response.json(
					{
						code: 400,
						message: "request exceeds the available context size",
						type: "exceed_context_size_error",
					},
					{ status: 400 },
				);
			}
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			const entry: Held = { release: () => {}, aborted: false };
			await new Promise<void>((resolve) => {
				entry.release = resolve;
				req.signal.addEventListener(
					"abort",
					() => {
						entry.aborted = true;
						resolve();
					},
					{ once: true },
				);
				held.push(entry);
			});
			inFlight--;
			return new Response(sseBody("OK"), {
				headers: { "content-type": "text/event-stream" },
			});
		}
		return new Response("not found", { status: 404 });
	},
});
const FAKE_BASE_URL = `http://localhost:${fakeServer.port}/v1`;

async function waitFor(
	cond: () => boolean | Promise<boolean>,
	what: string,
	timeoutMs = 10_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!(await cond())) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 20));
	}
}

// ── SSE client over the in-process app ────────────────────────────────────
type SseEvent = Record<string, unknown>;
interface ChatStream {
	events: SseEvent[];
	done: Promise<void>;
	status: number;
	waitForEvent: (
		pred: (e: SseEvent) => boolean,
		what: string,
	) => Promise<SseEvent>;
}

async function sendMessage(
	content: string,
	signal?: AbortSignal,
): Promise<ChatStream> {
	const res = await app.request(
		`/api/ai-conversations/${conversationId}/messages`,
		{
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ content }),
			signal,
		},
	);
	const events: SseEvent[] = [];
	const done = (async () => {
		if (!res.body) return;
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		try {
			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split("\n");
				buffer = lines.pop() ?? "";
				for (const line of lines) {
					if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
				}
			}
		} catch {
			// aborted by the test — the assertions look at server-side state
		}
	})();
	return {
		events,
		done,
		status: res.status,
		waitForEvent: async (pred, what) => {
			await waitFor(() => events.some(pred), what);
			const found = events.find(pred);
			if (!found) throw new Error(`no event for ${what}`);
			return found;
		},
	};
}

function releaseNext(): void {
	const next = held.shift();
	if (!next) throw new Error("no held completion to release");
	next.release();
}

async function authed(path: string, init: RequestInit = {}) {
	return app.request(path, {
		...init,
		headers: {
			...(init.headers ?? {}),
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
	});
}

async function setLimits(max_concurrency: number, max_queue: number) {
	const res = await authed(`/api/ai-config/${aiConfigId}`, {
		method: "PUT",
		body: JSON.stringify({ max_concurrency, max_queue }),
	});
	expect(res.status).toBe(200);
}

beforeAll(async () => {
	const loginRes = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});
	({ access_token: token } = (await loginRes.json()) as {
		access_token: string;
	});

	preExistingAiConfigs = await prisma.ai_configs.findMany();
	await prisma.ai_configs.deleteMany({});
	const cfgRes = await authed("/api/ai-config", {
		method: "POST",
		body: JSON.stringify({
			provider: "openai_compatible",
			model_name: FAKE_MODEL,
			api_key: "lm-studio",
			base_url: FAKE_BASE_URL,
			max_concurrency: 1,
			max_queue: 1,
		}),
	});
	expect(cfgRes.status).toBe(201);
	({ id: aiConfigId } = (await cfgRes.json()) as { id: number });

	const productRes = await authed("/api/products", {
		method: "POST",
		body: JSON.stringify({ name: "bun-test-ai-queue-product" }),
	});
	({ id: productId } = (await productRes.json()) as { id: number });
	const diagramRes = await authed("/api/diagrams", {
		method: "POST",
		body: JSON.stringify({
			name: "bun-test-ai-queue-diagram",
			product_id: productId,
			diagram_data: {
				nodes: [{ id: "n1", type: "process", data: { label: "Web App" } }],
				edges: [],
			},
		}),
	});
	expect(diagramRes.status).toBe(201);
	({ id: diagramId } = (await diagramRes.json()) as { id: number });
	const convRes = await authed("/api/ai-conversations", {
		method: "POST",
		body: JSON.stringify({ diagram_id: diagramId }),
	});
	expect(convRes.status).toBe(201);
	({ id: conversationId } = (await convRes.json()) as { id: number });
});

afterEach(async () => {
	// Every test must leave the model idle and the gate empty.
	for (const h of held.splice(0)) h.release();
	await waitFor(
		() =>
			generationGate.stats.running === 0 && generationGate.stats.queued === 0,
		"gate to drain",
	);
	completionsStarted = 0;
	maxInFlight = 0;
	forceErrorResponses = 0;
});

afterAll(async () => {
	await prisma.ai_conversations
		.deleteMany({ where: { diagram_id: diagramId } })
		.catch(() => {});
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
	await prisma.ai_configs.deleteMany({});
	for (const cfg of preExistingAiConfigs) {
		await prisma.ai_configs.create({ data: cfg });
	}
	fakeServer.stop(true);
});

async function userMessageExists(content: string): Promise<boolean> {
	return (
		(await prisma.ai_messages.count({
			where: { conversation_id: conversationId, role: "user", content },
		})) > 0
	);
}

describe("AI chat admission control (limit 1, queue 1)", () => {
	test("second message waits with a queue position, third is refused, and generations never overlap", async () => {
		const a = await sendMessage("msg A");
		expect(a.status).toBe(200);
		await waitFor(() => completionsStarted === 1, "A to reach the model");

		const b = await sendMessage("msg B");
		const queued = await b.waitForEvent(
			(e) => typeof e.queued === "number",
			"B's queue position",
		);
		expect(queued.queued).toBe(1);
		expect(completionsStarted).toBe(1); // B has NOT hit the model yet

		const c = await sendMessage("msg C");
		await c.done;
		const refused = c.events.find((e) => typeof e.error === "string");
		expect(String(refused?.error)).toContain("queue is full");
		// Refused before any persistent work: no orphaned user message.
		expect(await userMessageExists("msg C")).toBe(false);

		releaseNext(); // A finishes
		await a.done;
		expect(a.events.at(-1)?.done).toBe(true);
		await waitFor(() => completionsStarted === 2, "B to reach the model");
		releaseNext(); // B finishes
		await b.done;
		expect(b.events.at(-1)?.done).toBe(true);
		expect(
			(b.events.at(-1)?.message as { content: string } | undefined)?.content,
		).toBe("OK");

		expect(maxInFlight).toBe(1);
		expect(await userMessageExists("msg A")).toBe(true);
		expect(await userMessageExists("msg B")).toBe(true);
	}, 20_000);

	test("a client that disconnects while queued gives up its place and leaves no orphaned message", async () => {
		const a = await sendMessage("msg A2");
		await waitFor(() => completionsStarted === 1, "A2 to reach the model");

		const ctl = new AbortController();
		const d = await sendMessage("msg D", ctl.signal);
		await d.waitForEvent((e) => e.queued === 1, "D's queue position");
		expect(generationGate.stats.queued).toBe(1);

		ctl.abort();
		await d.done;
		await waitFor(
			() => generationGate.stats.queued === 0,
			"D to leave the queue",
		);
		await waitFor(
			async () => !(await userMessageExists("msg D")),
			"D's user message to be discarded",
		);

		releaseNext();
		await a.done;
		expect(completionsStarted).toBe(1); // D never reached the model
	}, 20_000);

	test("a client that disconnects mid-generation cancels the upstream model request and frees the slot", async () => {
		const ctl = new AbortController();
		const a = await sendMessage("msg A3", ctl.signal);
		await waitFor(() => completionsStarted === 1, "A3 to reach the model");
		const upstream = held[0];
		expect(upstream).toBeDefined();

		ctl.abort();
		await a.done;
		await waitFor(() => upstream?.aborted === true, "upstream request abort");
		await waitFor(() => generationGate.stats.running === 0, "slot release");
		held.splice(0); // already resolved by the abort
		await waitFor(
			async () => !(await userMessageExists("msg A3")),
			"A3's user message to be discarded",
		);

		// The model is free again: a fresh message runs immediately.
		const e = await sendMessage("msg E");
		await waitFor(() => completionsStarted === 2, "E to reach the model");
		expect(e.events.some((ev) => typeof ev.queued === "number")).toBe(false);
		releaseNext();
		await e.done;
		expect(e.events.at(-1)?.done).toBe(true);
	}, 20_000);

	test("a client that disconnects right as the reply is being delivered never leaks the slot", async () => {
		// A real incident: the browser tab closed (or its fetch aborted)
		// at the exact instant `pull()` was mid-`await` on the generator's
		// final value — the ReadableStream's `cancel()` and that pending
		// `pull()` raced, `controller.enqueue()` threw "Controller is
		// already closed", and the async generator was left suspended
		// mid-`yield` forever: its `finally` (which releases the gate slot)
		// never ran. With this provider's concurrency limit of 1, that one
		// stuck slot silently froze every future generation behind an
		// unadvancing queue until the process was restarted. Aborting right
		// as the held completion is released reproduces that same window;
		// whichever of `cancel()` / `pull()`'s catch actually fires, the
		// slot must come free within a few seconds regardless — never left
		// stuck.
		const ctl = new AbortController();
		const a = await sendMessage("msg leak-check", ctl.signal);
		await waitFor(() => completionsStarted === 1, "reach the model");
		releaseNext();
		ctl.abort();
		await a.done.catch(() => {});
		await waitFor(
			() => generationGate.stats.running === 0,
			"the slot to be released despite the race",
			5_000,
		);

		// The model is free again: a fresh message runs immediately, not
		// queued behind a phantom generation.
		const next = await sendMessage("msg after-leak-check");
		await waitFor(
			() => completionsStarted === 2,
			"next message to reach the model",
		);
		expect(next.events.some((ev) => typeof ev.queued === "number")).toBe(false);
		releaseNext();
		await next.done;
		expect(next.events.at(-1)?.done).toBe(true);
	}, 20_000);

	test("raising the limit in Settings lets generations overlap on the next request", async () => {
		await setLimits(2, 1);
		const a = await sendMessage("msg A4");
		const b = await sendMessage("msg B4");
		await waitFor(() => completionsStarted === 2, "both to reach the model");
		expect(maxInFlight).toBe(2);
		expect(b.events.some((ev) => typeof ev.queued === "number")).toBe(false);
		releaseNext();
		releaseNext();
		await Promise.all([a.done, b.done]);
		await setLimits(1, 1);
	}, 20_000);
});

describe("AI chat — an ordinary generation failure discards the unanswerable user message", () => {
	// Not a client disconnect (that path already worked) — a normal failure
	// the provider itself reports, e.g. the context-size-exceeded 400 a live
	// analysis actually hit. Before this fix, only the abort path cleaned up;
	// a generic failure left the user's message behind with no reply, so a
	// retry in the same conversation sent the model two consecutive user
	// turns with nothing in between.
	test("a provider error deletes the orphaned user message instead of leaving it unanswered", async () => {
		forceErrorResponses = 1;
		const a = await sendMessage("msg will-fail");
		await a.done;
		const err = a.events.find((e) => typeof e.error === "string");
		expect(err).toBeDefined();
		expect(await userMessageExists("msg will-fail")).toBe(false);
	}, 20_000);

	test("retrying in the same conversation after a failure never produces two consecutive user turns", async () => {
		// Only messages sequential to THIS test's own turns matter here — the
		// concurrency-queue tests above legitimately leave two user rows with
		// no assistant between them (both created up front, the second one
		// waiting its turn), which is by design, not this bug. Isolate this
		// test's own rows by their post-baseline id instead of asserting over
		// the whole conversation's history.
		const baseline = await prisma.ai_messages.aggregate({
			where: { conversation_id: conversationId },
			_max: { id: true },
		});
		const baselineId = baseline._max.id ?? 0;

		forceErrorResponses = 1;
		const failed = await sendMessage("msg retry-first-attempt");
		await failed.done;
		expect(await userMessageExists("msg retry-first-attempt")).toBe(false);

		const retried = await sendMessage("msg retry-second-attempt");
		await waitFor(
			() => completionsStarted === 2,
			"the retry to reach the model",
		);
		releaseNext();
		await retried.done;
		expect(retried.events.at(-1)?.done).toBe(true);

		const roles = await prisma.ai_messages.findMany({
			where: { conversation_id: conversationId, id: { gt: baselineId } },
			orderBy: { id: "asc" },
			select: { role: true },
		});
		// The failed attempt left nothing behind, so this test's own rows
		// should be exactly [user, assistant] — never [user, user].
		expect(roles.map((r) => r.role)).toEqual(["user", "assistant"]);
	}, 20_000);
});
