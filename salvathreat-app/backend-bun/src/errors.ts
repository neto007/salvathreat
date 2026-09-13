/**
 * Error shapes that must match FastAPI's defaults byte-for-byte, captured
 * live from the running Python backend (see docs/bun-migration-plan.md §4
 * rule 4):
 *
 *   401 (missing/invalid bearer):  {"detail":"Not authenticated"}
 *   401 (bad login):               {"detail":"Incorrect email or password"}
 *   403 (PermissionDenied):        {"detail":"..."}
 *   422 (validation, missing):     {"detail":[{"type":"missing","loc":["body","email"],"msg":"Field required","input":{}}]}
 *   422 (validation, wrong type):  {"detail":[{"type":"string_type","loc":["body","email"],"msg":"Input should be a valid string","input":123}]}
 *
 * `HttpError` covers the first three. `zodToFastApiDetail` covers the
 * fourth for the two dominant Zod issue shapes (missing key, wrong
 * primitive type at a leaf). Pydantic v2 has dozens of other `type` values
 * (enum mismatches, string-format failures, custom validator messages like
 * the password-strength rule in `schemas/user.py`) — those get mapped
 * endpoint-by-endpoint as each schema is ported, and verified by the parity
 * suite (docs/bun-migration-plan.md §5.2), not guessed here.
 */
import type { Context } from "hono";
import type { ZodError, ZodIssue } from "zod";
import type { AppEnv } from "./hono-env";

export class HttpError extends Error {
	constructor(
		public status: number,
		public detail: string | unknown[],
		public headers?: Record<string, string>,
	) {
		super(typeof detail === "string" ? detail : JSON.stringify(detail));
	}
}

const SCIM_ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";

/**
 * Port of `backend/app/routers/scim.py::ScimError`. SCIM 2.0 (RFC 7644) has
 * its own error envelope and media type (`application/scim+json`), wired up
 * in `backend/app/main.py` as a dedicated exception handler — replicated in
 * `errorHandler` below rather than forcing SCIM errors through the generic
 * `{"detail": ...}` shape every other endpoint uses.
 */
export class ScimError extends Error {
	constructor(
		public detail: string,
		public status: number,
		public scimType?: string,
		public headers?: Record<string, string>,
	) {
		super(detail);
	}

	body() {
		const payload: Record<string, unknown> = {
			schemas: [SCIM_ERROR_SCHEMA],
			detail: this.detail,
			status: String(this.status),
		};
		if (this.scimType) payload.scimType = this.scimType;
		return payload;
	}
}

function valueAtPath(obj: unknown, path: readonly PropertyKey[]): unknown {
	let cur = obj;
	for (const key of path) {
		if (cur === null || typeof cur !== "object") return undefined;
		cur = (cur as Record<PropertyKey, unknown>)[key];
	}
	return cur;
}

const TYPE_MESSAGES: Record<string, string> = {
	string: "Input should be a valid string",
	number: "Input should be a valid number",
	boolean: "Input should be a valid boolean",
	object: "Input should be a valid dictionary",
	array: "Input should be a valid list",
};

const TYPE_NAMES: Record<string, string> = {
	string: "string_type",
	number: "int_type",
	boolean: "bool_type",
	object: "dict_type",
	array: "list_type",
};

/**
 * `where`: FastAPI prefixes the loc with where the data came from — "body"
 * for a JSON payload, "query" for query params, "path" for path params.
 */
export function zodToFastApiDetail(
	error: ZodError,
	rawInput: unknown,
	where: "body" | "query" | "path" = "body",
) {
	return error.issues.map((issue: ZodIssue) => {
		const loc = [where, ...issue.path];
		if (issue.code === "invalid_type" && "expected" in issue) {
			const parentPath = issue.path.slice(0, -1);
			const received = valueAtPath(rawInput, issue.path);
			const isMissing =
				received === undefined && issue.message.includes("received undefined");
			if (isMissing) {
				return {
					type: "missing",
					loc,
					msg: "Field required",
					input: valueAtPath(rawInput, parentPath) ?? {},
				};
			}
			const expected = (issue as { expected: string }).expected;
			return {
				type: TYPE_NAMES[expected] ?? `${expected}_type`,
				loc,
				msg: TYPE_MESSAGES[expected] ?? `Input should be a valid ${expected}`,
				input: received,
			};
		}
		// Fallback for issue kinds not yet mapped 1:1 to a Pydantic `type` —
		// still shaped like a Pydantic error, just with Zod's own message.
		return {
			type: issue.code,
			loc,
			msg: issue.message,
			input: valueAtPath(rawInput, issue.path),
		};
	});
}

/** Hono onError handler — mirrors FastAPI's default exception → JSON mapping. */
export function errorHandler(err: Error, c: Context<AppEnv>): Response {
	if (err instanceof ScimError) {
		const headers = new Headers({ "content-type": "application/scim+json" });
		for (const [k, v] of Object.entries(err.headers ?? {})) headers.set(k, v);
		return new Response(JSON.stringify(err.body()), {
			status: err.status,
			headers,
		});
	}
	if (err instanceof HttpError) {
		const body = { detail: err.detail };
		const headers = new Headers({ "content-type": "application/json" });
		for (const [k, v] of Object.entries(err.headers ?? {})) headers.set(k, v);
		return new Response(JSON.stringify(body), { status: err.status, headers });
	}
	c.get("logger")?.error({ err }, "unhandled error");
	return c.json({ detail: "Internal Server Error" }, 500);
}
