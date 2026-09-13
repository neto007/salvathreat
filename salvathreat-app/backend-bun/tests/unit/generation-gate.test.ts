/**
 * Pure unit tests for the AI generation admission gate — no DB, no model.
 * The behaviours pinned here are the ones a user would actually notice:
 * a second request against a limit-1 model waits instead of racing, it is
 * told its place in line, an over-full queue is refused before any work,
 * and a client that disconnects while waiting gives up its place.
 */
import { describe, expect, test } from "bun:test";
import {
	DEFAULT_CLOUD_CONCURRENCY,
	DEFAULT_LOCAL_CONCURRENCY,
	DEFAULT_MAX_QUEUE,
	effectiveGenerationLimits,
	GenerationAbortedError,
	GenerationGate,
	GenerationQueueFullError,
} from "../../src/ai/generation-gate";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("GenerationGate", () => {
	test("admits immediately while under the limit", async () => {
		const gate = new GenerationGate();
		const release = await gate.acquire({ limit: 2, maxQueue: 0 });
		expect(gate.stats).toEqual({ running: 1, queued: 0 });
		release();
		expect(gate.stats).toEqual({ running: 0, queued: 0 });
	});

	test("release is idempotent", async () => {
		const gate = new GenerationGate();
		const release = await gate.acquire({ limit: 1, maxQueue: 0 });
		release();
		release();
		expect(gate.stats.running).toBe(0);
	});

	test("second caller on a limit-1 gate waits, reports position, then runs after release", async () => {
		const gate = new GenerationGate();
		const release1 = await gate.acquire({ limit: 1, maxQueue: 3 });

		const positions: number[] = [];
		let admitted = false;
		const ticket2 = gate
			.acquire({ limit: 1, maxQueue: 3, onPosition: (p) => positions.push(p) })
			.then((r) => {
				admitted = true;
				return r;
			});

		await tick();
		expect(admitted).toBe(false);
		expect(positions).toEqual([1]);
		expect(gate.stats).toEqual({ running: 1, queued: 1 });

		release1();
		const release2 = await ticket2;
		expect(admitted).toBe(true);
		expect(gate.stats).toEqual({ running: 1, queued: 0 });
		release2();
	});

	test("queue is FIFO and positions shift as the line moves", async () => {
		const gate = new GenerationGate();
		const releaseA = await gate.acquire({ limit: 1, maxQueue: 5 });
		const order: string[] = [];
		const posB: number[] = [];
		const posC: number[] = [];
		const b = gate
			.acquire({ limit: 1, maxQueue: 5, onPosition: (p) => posB.push(p) })
			.then((r) => {
				order.push("B");
				return r;
			});
		const c = gate
			.acquire({ limit: 1, maxQueue: 5, onPosition: (p) => posC.push(p) })
			.then((r) => {
				order.push("C");
				return r;
			});
		expect(posB).toEqual([1]);
		expect(posC).toEqual([2]);

		releaseA();
		const releaseB = await b;
		expect(order).toEqual(["B"]);
		expect(posC.at(-1)).toBe(1);

		releaseB();
		const releaseC = await c;
		expect(order).toEqual(["B", "C"]);
		releaseC();
	});

	test("refuses synchronously when the queue is full, before any async work", async () => {
		const gate = new GenerationGate();
		const release = await gate.acquire({ limit: 1, maxQueue: 1 });
		const waiting = gate.acquire({ limit: 1, maxQueue: 1 });
		expect(() => gate.acquire({ limit: 1, maxQueue: 1 })).toThrow(
			GenerationQueueFullError,
		);
		expect(gate.stats).toEqual({ running: 1, queued: 1 });
		release();
		(await waiting)();
	});

	test("maxQueue 0 means fail fast instead of waiting", async () => {
		const gate = new GenerationGate();
		const release = await gate.acquire({ limit: 1, maxQueue: 0 });
		expect(() => gate.acquire({ limit: 1, maxQueue: 0 })).toThrow(
			GenerationQueueFullError,
		);
		release();
	});

	test("aborting while queued drops the waiter and re-numbers those behind it", async () => {
		const gate = new GenerationGate();
		const releaseA = await gate.acquire({ limit: 1, maxQueue: 5 });
		const ctl = new AbortController();
		const b = gate.acquire({ limit: 1, maxQueue: 5, signal: ctl.signal });
		const posC: number[] = [];
		const c = gate.acquire({
			limit: 1,
			maxQueue: 5,
			onPosition: (p) => posC.push(p),
		});
		expect(posC).toEqual([2]);

		ctl.abort();
		await expect(b).rejects.toBeInstanceOf(GenerationAbortedError);
		expect(gate.stats).toEqual({ running: 1, queued: 1 });
		expect(posC.at(-1)).toBe(1);

		releaseA();
		(await c)();
	});

	test("an already-aborted signal is refused synchronously", () => {
		const gate = new GenerationGate();
		const ctl = new AbortController();
		ctl.abort();
		expect(() =>
			gate.acquire({ limit: 1, maxQueue: 1, signal: ctl.signal }),
		).toThrow(GenerationAbortedError);
		expect(gate.stats).toEqual({ running: 0, queued: 0 });
	});

	test("a raised limit takes effect for later callers without a restart", async () => {
		const gate = new GenerationGate();
		const r1 = await gate.acquire({ limit: 1, maxQueue: 1 });
		// Admin bumps the limit to 2 in Settings: the next request runs at once.
		const r2 = await gate.acquire({ limit: 2, maxQueue: 1 });
		expect(gate.stats).toEqual({ running: 2, queued: 0 });
		r1();
		r2();
	});
});

describe("effectiveGenerationLimits", () => {
	test("local OpenAI-compatible server defaults to one generation at a time", () => {
		expect(
			effectiveGenerationLimits({
				provider: "openai_compatible",
				max_concurrency: null,
				max_queue: null,
			}),
		).toEqual({
			limit: DEFAULT_LOCAL_CONCURRENCY,
			maxQueue: DEFAULT_MAX_QUEUE,
		});
	});

	test("cloud providers default to a higher limit", () => {
		expect(
			effectiveGenerationLimits({
				provider: "anthropic",
				max_concurrency: null,
				max_queue: null,
			}).limit,
		).toBe(DEFAULT_CLOUD_CONCURRENCY);
	});

	test("explicit values from Settings win over the defaults", () => {
		expect(
			effectiveGenerationLimits({
				provider: "openai_compatible",
				max_concurrency: 2,
				max_queue: 0,
			}),
		).toEqual({ limit: 2, maxQueue: 0 });
	});
});
