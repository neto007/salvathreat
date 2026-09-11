/**
 * Parses and validates a JSON request body against a Zod schema, raising the
 * same 422 shape FastAPI/Pydantic would (see errors.ts). Equivalent to a
 * FastAPI route parameter typed as a Pydantic model.
 */
import type { Context } from "hono";
import type { ZodType, z } from "zod";
import { HttpError, zodToFastApiDetail } from "./errors";

export async function parseJsonBody<T extends ZodType>(
	c: Context,
	schema: T,
): Promise<z.infer<T>> {
	return (await parseJsonBodyWithRaw(c, schema)).data;
}

/**
 * Like `parseJsonBody`, but also returns the raw parsed JSON — needed by
 * PATCH/PUT-style handlers that must know which keys were actually present
 * in the request (Pydantic's `exclude_unset`), since the request body can
 * only be read once.
 */
export async function parseJsonBodyWithRaw<T extends ZodType>(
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
		throw new HttpError(422, zodToFastApiDetail(result.error, raw, "body"));
	}
	return { data: result.data, raw };
}
