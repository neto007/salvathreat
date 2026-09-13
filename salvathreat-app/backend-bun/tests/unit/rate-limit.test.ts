/**
 * Unit tests for the fixed-window limiter backing `rateLimit` (see
 * `src/auth/rate-limit.ts`) — the `hit()` core logic directly, not through
 * an HTTP login call. `rateLimit`'s own Hono middleware disables enforcement
 * under `NODE_ENV=test` (every `bun test` run shares one process, so dozens
 * of test files logging in far more than 10 times/minute is normal, not a
 * brute force), so this is the only place the actual limiting behavior gets
 * exercised.
 */
import { describe, expect, test } from "bun:test";
import { hit } from "../../src/auth/rate-limit";

describe("hit", () => {
	test("allows up to `limit` calls within the window, then blocks", () => {
		const key = `test-key-${Date.now()}-a`;
		for (let i = 0; i < 5; i++) {
			expect(hit(key, 5, 60_000)).toBe(true);
		}
		expect(hit(key, 5, 60_000)).toBe(false);
		expect(hit(key, 5, 60_000)).toBe(false);
	});

	test("different keys have independent buckets", () => {
		const keyA = `test-key-${Date.now()}-b`;
		const keyB = `test-key-${Date.now()}-c`;
		for (let i = 0; i < 3; i++) expect(hit(keyA, 3, 60_000)).toBe(true);
		expect(hit(keyA, 3, 60_000)).toBe(false);
		// keyB's bucket is untouched by keyA's exhaustion.
		expect(hit(keyB, 3, 60_000)).toBe(true);
	});

	test("resets once the window elapses", async () => {
		const key = `test-key-${Date.now()}-d`;
		const windowMs = 50;
		expect(hit(key, 1, windowMs)).toBe(true);
		expect(hit(key, 1, windowMs)).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, windowMs + 20));
		expect(hit(key, 1, windowMs)).toBe(true);
	});
});
