/** Port of `backend/app/schemas/scim_token.py`. */
import { z } from "zod";

export const ScimTokenCreateSchema = z.object({
	name: z.string().min(1).max(128),
});

/** Row shape needed to serialize a `ScimTokenRead`/`ScimTokenCreated` response — a Prisma `scim_tokens` row. */
export interface ScimTokenRow {
	id: number;
	name: string;
	last_used_at: Date | null;
	created_at: Date;
}

/** Field order matches `ScimTokenRead` declaration order exactly. */
export function serializeScimToken(token: ScimTokenRow) {
	return {
		id: token.id,
		name: token.name,
		last_used_at: token.last_used_at ? token.last_used_at.toISOString() : null,
		created_at: token.created_at.toISOString(),
	};
}

/**
 * Field order matches `ScimTokenCreated(ScimTokenRead)` — base fields
 * first, then the raw `token`, shown to the caller exactly once and never
 * persisted (only its SHA-256 hash is stored).
 */
export function serializeScimTokenCreated(
	token: ScimTokenRow,
	rawToken: string,
) {
	return {
		...serializeScimToken(token),
		token: rawToken,
	};
}
