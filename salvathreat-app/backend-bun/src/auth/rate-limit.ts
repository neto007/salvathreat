/**
 * Fixed-window rate limiting for unauthenticated, brute-forceable endpoints
 * (`POST /auth/login`, `POST /auth/ldap/:provider/login`) — the Python
 * source had this via `@limiter.limit("10/minute")` (see
 * `docs/bun-migration-findings.md` #? / Fase 11 of the plan), but it was
 * never ported to backend-bun. The Python backend has since been fully
 * retired (only empty `__pycache__` dirs remain under `backend/`), so this
 * is a plain from-scratch implementation rather than a port — no need to
 * match slowapi's exact response body, just the same practical protection.
 *
 * In-memory, per-process: correct for this app's single-instance deployment
 * (see `main.ts`); would need a shared store (Redis) behind a load balancer
 * with multiple backend-bun instances.
 */
import type { Context, Next } from "hono";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";

interface Bucket {
	count: number;
	resetAt: number;
}

const buckets = new Map<string, Bucket>();

/**
 * Evicts expired buckets on access instead of a separate timer — this map
 * only ever holds as many entries as there are distinct recent clients.
 * Exported for direct unit testing (see rate-limit.test.ts) — `rateLimit`
 * itself is disabled under `NODE_ENV=test` (see its own comment), so the
 * only way to exercise this core logic in a test is to call it directly.
 */
export function hit(key: string, limit: number, windowMs: number): boolean {
	const now = Date.now();
	const bucket = buckets.get(key);
	if (!bucket || now >= bucket.resetAt) {
		buckets.set(key, { count: 1, resetAt: now + windowMs });
		return true;
	}
	if (bucket.count >= limit) return false;
	bucket.count += 1;
	return true;
}

/** Behind Caddy (see `caddy/`), the real client address is in `X-Forwarded-For`; falls back to `X-Real-IP`, then a shared bucket for direct/dev access with neither header. */
function clientKey(c: Context): string {
	const forwardedFor = c.req.header("x-forwarded-for");
	if (forwardedFor) return forwardedFor.split(",")[0]?.trim() || "unknown";
	return c.req.header("x-real-ip") ?? "unknown";
}

/** Hono middleware: `limit` requests per `windowMs` per client, keyed by IP. Throws 429 once exceeded. */
export function rateLimit(limit: number, windowMs: number) {
	return async (c: Context<AppEnv>, next: Next) => {
		// The whole `bun test` run shares one process (and so one in-memory
		// bucket map) across every test file — dozens of them log in far more
		// than 10 times/minute as a matter of course, which isn't the brute
		// force this exists to catch. `bun test` sets `NODE_ENV=test`
		// automatically (confirmed: no explicit env file does this), so this
		// is a reliable, test-runner-specific signal, not a general
		// "trust NODE_ENV from anywhere" assumption. The limiter's own logic
		// (`hit`) still gets direct unit coverage — see rate-limit.test.ts.
		if (Bun.env.NODE_ENV !== "test") {
			const key = `${c.req.path}:${clientKey(c)}`;
			if (!hit(key, limit, windowMs)) {
				throw new HttpError(
					429,
					"Too many attempts. Please wait a minute and try again.",
					{ "Retry-After": String(Math.ceil(windowMs / 1000)) },
				);
			}
		}
		await next();
	};
}
