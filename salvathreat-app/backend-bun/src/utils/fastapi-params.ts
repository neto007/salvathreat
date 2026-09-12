/**
 * Replicates FastAPI/Pydantic's exact 422 error shape for `int` path and
 * query parameters (see `errors.ts`'s header comment on the 422 parity gap:
 * these `type` values — `int_parsing`, `greater_than_equal`,
 * `less_than_equal` — aren't covered by the generic Zod-issue mapper, so the
 * three routers that need them (attack, search, analytics) validate by hand
 * here rather than guessing at a shape). Shapes captured live from the
 * Python backend with `curl` (see docs/bun-migration-findings.md).
 */
import { HttpError } from "../errors";

const INT_RE = /^-?\d+$/;

/**
 * Parse a required `int` path parameter (e.g. `diagram_threat_id`).
 * Mirrors FastAPI: non-integer -> 422 `int_parsing`.
 */
export function parseIntPathParam(name: string, raw: string): number {
	if (!INT_RE.test(raw)) {
		throw new HttpError(422, [
			{
				type: "int_parsing",
				loc: ["path", name],
				msg: "Input should be a valid integer, unable to parse string as an integer",
				input: raw,
			},
		]);
	}
	return Number(raw);
}

/**
 * Parse an optional `int` query parameter with FastAPI `Query(default=...,
 * ge=..., le=...)` semantics. `raw` is `undefined` when the param is absent
 * (the caller's default applies, no validation runs — same as FastAPI).
 */
export function parseIntQueryParam(
	name: string,
	raw: string | undefined,
	opts: { default: number; ge?: number; le?: number },
): number {
	if (raw === undefined) return opts.default;
	if (!INT_RE.test(raw)) {
		throw new HttpError(422, [
			{
				type: "int_parsing",
				loc: ["query", name],
				msg: "Input should be a valid integer, unable to parse string as an integer",
				input: raw,
			},
		]);
	}
	const value = Number(raw);
	if (opts.ge !== undefined && value < opts.ge) {
		throw new HttpError(422, [
			{
				type: "greater_than_equal",
				loc: ["query", name],
				msg: `Input should be greater than or equal to ${opts.ge}`,
				input: raw,
				ctx: { ge: opts.ge },
			},
		]);
	}
	if (opts.le !== undefined && value > opts.le) {
		throw new HttpError(422, [
			{
				type: "less_than_equal",
				loc: ["query", name],
				msg: `Input should be less than or equal to ${opts.le}`,
				input: raw,
				ctx: { le: opts.le },
			},
		]);
	}
	return value;
}
