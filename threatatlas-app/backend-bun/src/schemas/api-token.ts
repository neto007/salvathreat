/** Port of the inline schemas in `backend/app/routers/api_tokens.py`. */
import { z } from "zod";

export const ApiTokenCreateSchema = z.object({
	name: z.string(),
});

/** Row shape needed to serialize an `ApiToken` response — a Prisma `api_tokens` row. */
export interface ApiTokenRow {
	id: number;
	name: string;
	prefix: string;
	last_used_at: Date | null;
	expires_at: Date | null;
	created_at: Date;
}

/** Field order matches `ApiTokenRead` declaration order exactly. */
export function serializeApiToken(token: ApiTokenRow) {
	return {
		id: token.id,
		name: token.name,
		prefix: token.prefix,
		last_used_at: token.last_used_at ? token.last_used_at.toISOString() : null,
		expires_at: token.expires_at ? token.expires_at.toISOString() : null,
		created_at: token.created_at.toISOString(),
	};
}

/**
 * Field order matches `ApiTokenCreated(ApiTokenRead)` — base fields first,
 * then the raw `token`, shown to the caller exactly once and never
 * persisted (only its hash is stored).
 */
export function serializeApiTokenCreated(token: ApiTokenRow, rawToken: string) {
	return {
		...serializeApiToken(token),
		token: rawToken,
	};
}
