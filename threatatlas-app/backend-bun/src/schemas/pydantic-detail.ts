/**
 * Extends `errors.ts`'s `zodToFastApiDetail` with three more Pydantic v2
 * 422 shapes needed by the OIDC/LDAP/SCIM config schemas — numeric/string
 * range checks and `Literal[...]` enum mismatches — without touching that
 * shared file (same "kept local to this module" rationale as
 * `schemas/user.ts::parsePydanticJsonBody`, which added its own two extra
 * shapes locally rather than extending `errors.ts`). Shapes captured live
 * against the Python backend (`admin@acme.com`/`Admin@1234`, 2026-09-11):
 *
 *   string too short: {"type":"string_too_short","loc":[...],"msg":"String should have at least 1 character","ctx":{"min_length":1}}
 *   string too long:  {"type":"string_too_long","loc":[...],"msg":"String should have at most 128 characters","ctx":{"max_length":128}}
 *   number too small: {"type":"greater_than_equal","loc":[...],"msg":"Input should be greater than or equal to 1","ctx":{"ge":1}}
 *   number too big:   {"type":"less_than_equal","loc":[...],"msg":"Input should be less than or equal to 65535","ctx":{"le":65535}}
 *   enum mismatch:    {"type":"literal_error","loc":[...],"msg":"Input should be 'plain', 'start_tls' or 'simple_tls'","ctx":{"expected":"'plain', 'start_tls' or 'simple_tls'"}}
 */
import type { Context } from "hono";
import type { ZodType, z } from "zod";
import { HttpError, zodToFastApiDetail } from "../errors";

function formatLiteralOptions(values: readonly unknown[]): string {
	const quoted = values.map((v) => `'${v}'`);
	if (quoted.length <= 1) return quoted.join("");
	return `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
}

function pluralize(n: number): string {
	return n === 1 ? "character" : "characters";
}

/** Reshapes zod's `too_small`/`too_big`/`invalid_value` issues into their Pydantic v2 equivalents. */
function toPydanticDetail(error: { issues: readonly unknown[] }, raw: unknown) {
	const base = zodToFastApiDetail(
		error as Parameters<typeof zodToFastApiDetail>[0],
		raw,
		"body",
	);
	return base.map((entry, i) => {
		const issue = error.issues[i] as {
			code: string;
			origin?: string;
			minimum?: number;
			maximum?: number;
			values?: unknown[];
		};

		if (issue.code === "too_small" && issue.minimum !== undefined) {
			if (issue.origin === "string") {
				return {
					...entry,
					type: "string_too_short",
					msg: `String should have at least ${issue.minimum} ${pluralize(issue.minimum)}`,
					ctx: { min_length: issue.minimum },
				};
			}
			if (issue.origin === "number") {
				return {
					...entry,
					type: "greater_than_equal",
					msg: `Input should be greater than or equal to ${issue.minimum}`,
					ctx: { ge: issue.minimum },
				};
			}
		}

		if (issue.code === "too_big" && issue.maximum !== undefined) {
			if (issue.origin === "string") {
				return {
					...entry,
					type: "string_too_long",
					msg: `String should have at most ${issue.maximum} ${pluralize(issue.maximum)}`,
					ctx: { max_length: issue.maximum },
				};
			}
			if (issue.origin === "number") {
				return {
					...entry,
					type: "less_than_equal",
					msg: `Input should be less than or equal to ${issue.maximum}`,
					ctx: { le: issue.maximum },
				};
			}
		}

		if (issue.code === "invalid_value" && Array.isArray(issue.values)) {
			const expected = formatLiteralOptions(issue.values);
			return {
				...entry,
				type: "literal_error",
				msg: `Input should be ${expected}`,
				ctx: { expected },
			};
		}

		return entry;
	});
}

export async function parsePydanticJsonBodyWithRaw<T extends ZodType>(
	c: Context,
	schema: T,
): Promise<{ data: z.infer<T>; raw: unknown }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		raw = undefined;
	}
	const result = schema.safeParse(raw);
	if (!result.success) {
		throw new HttpError(422, toPydanticDetail(result.error, raw));
	}
	return { data: result.data, raw };
}

export async function parsePydanticJsonBody<T extends ZodType>(
	c: Context,
	schema: T,
): Promise<z.infer<T>> {
	return (await parsePydanticJsonBodyWithRaw(c, schema)).data;
}
