/**
 * Port of `backend/app/auth/scim_auth.py`. SCIM 2.0 endpoints authenticate
 * with their own bearer token (a `scim_tokens` row), separate from the JWT
 * / `ta_` API token scheme in `auth/dependencies.ts`.
 */
import { createHash, randomBytes } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { prisma } from "../database";
import { ScimError } from "../errors";
import type { AppEnv } from "../hono-env";

/** Return a URL-safe bearer token. Shown to the admin once. Matches Python's `secrets.token_urlsafe(32)`. */
export function generateScimToken(): string {
	return randomBytes(32).toString("base64url");
}

export function hashScimToken(raw: string): string {
	return createHash("sha256").update(raw, "utf-8").digest("hex");
}

const SCIM_TOKEN_KEY = "scimToken";

export interface ScimTokenContext {
	id: number;
}

/** Require a valid SCIM bearer token and stamp `last_used_at`. */
export const verifyScimToken: MiddlewareHandler<AppEnv> = async (c, next) => {
	const authHeader = c.req.header("authorization");
	const match = authHeader?.match(/^Bearer (.+)$/i);
	if (!match || !match[1]) {
		throw new ScimError("Missing SCIM bearer token", 401, undefined, {
			"WWW-Authenticate": "Bearer",
		});
	}

	const token = await prisma.scim_tokens.findUnique({
		where: { token_hash: hashScimToken(match[1]) },
	});
	if (!token) {
		throw new ScimError("Invalid SCIM bearer token", 401, undefined, {
			"WWW-Authenticate": "Bearer",
		});
	}

	await prisma.scim_tokens.update({
		where: { id: token.id },
		data: { last_used_at: new Date() },
	});
	c.set(SCIM_TOKEN_KEY, { id: token.id } satisfies ScimTokenContext);
	await next();
};
