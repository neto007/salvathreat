/** Port of `backend/app/routers/api_tokens.py` — CRUD for user-owned API tokens (machine-to-machine / CI access). */
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	ApiTokenCreateSchema,
	serializeApiToken,
	serializeApiTokenCreated,
} from "../schemas/api-token";
import { parseJsonBody } from "../validate";

export const apiTokensRouter = new Hono<AppEnv>();
apiTokensRouter.use("*", requireAuth);

const TOKEN_PREFIX = "ta_";

/**
 * Same generation scheme as Python's `secrets.token_urlsafe(32)`: 32
 * cryptographically-random bytes, base64url-encoded, no padding — Node's
 * `base64url` buffer encoding produces the identical unpadded format.
 */
function generateRaw(): string {
	return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

/** Identical one-liner to `_hash_token` in `backend/app/auth/dependencies.py` / `auth/dependencies.ts`'s private `hashToken`. */
function hashToken(raw: string): string {
	return createHash("sha256").update(raw, "utf-8").digest("hex");
}

apiTokensRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const tokens = await prisma.api_tokens.findMany({
		where: { user_id: user.id },
		orderBy: { created_at: "desc" },
	});
	return c.json(tokens.map(serializeApiToken));
});

apiTokensRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	const body = await parseJsonBody(c, ApiTokenCreateSchema);

	const existingCount = await prisma.api_tokens.count({
		where: { user_id: user.id },
	});
	if (existingCount >= 20) {
		throw new HttpError(
			400,
			"Maximum of 20 API tokens per user reached. Revoke an existing token before creating a new one.",
		);
	}

	const raw = generateRaw();
	const prefix = raw.slice(0, 10); // "ta_" + 7 chars
	const row = await prisma.api_tokens.create({
		data: {
			name: body.name,
			token_hash: hashToken(raw),
			prefix,
			user_id: user.id,
		},
	});
	return c.json(serializeApiTokenCreated(row, raw), 201);
});

apiTokensRouter.delete("/:tokenId", async (c) => {
	const user = getCurrentUser(c);
	const tokenId = Number(c.req.param("tokenId"));

	const row = await prisma.api_tokens.findFirst({
		where: { id: tokenId, user_id: user.id },
	});
	if (!row) {
		throw new HttpError(404, "Token not found");
	}
	await prisma.api_tokens.delete({ where: { id: row.id } });
	return c.body(null, 204);
});
