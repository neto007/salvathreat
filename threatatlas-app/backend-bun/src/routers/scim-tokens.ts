/**
 * Port of `backend/app/routers/scim_tokens.py` — admin CRUD for SCIM 2.0
 * bearer tokens used by an external IdP to provision users. Admin-only
 * (`require_admin`, i.e. `effective_role === "admin"` — verified against
 * the Python source, not assumed).
 *
 * Token generation/hashing mirrors `backend/app/auth/scim_auth.py`
 * (`generate_token`/`hash_token`) exactly: `secrets.token_urlsafe(32)` ==
 * 32 cryptographically-random bytes, base64url-encoded, no padding (same
 * scheme `routers/api-tokens.ts` already uses for personal API tokens,
 * minus the `ta_` prefix — SCIM tokens have none in Python); hash is plain
 * SHA-256 hex, not the `ta_`-prefixed personal-token scheme.
 *
 * Scope note: this router is ONLY the admin-facing token CRUD. Actually
 * verifying a SCIM bearer token on incoming SCIM requests
 * (`auth/scim_auth.py::verify_scim_token`, the `/scim/v2/*` routers) is out
 * of scope here.
 */
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { requireAdmin } from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import { parsePydanticJsonBody } from "../schemas/pydantic-detail";
import {
	ScimTokenCreateSchema,
	serializeScimToken,
	serializeScimTokenCreated,
} from "../schemas/scim-token";

export const scimTokensRouter = new Hono<AppEnv>();
scimTokensRouter.use("*", requireAuth);

/** Same generation scheme as Python's `secrets.token_urlsafe(32)`. */
function generateToken(): string {
	return randomBytes(32).toString("base64url");
}

/** Identical one-liner to `hash_token` in `backend/app/auth/scim_auth.py`. */
function hashToken(raw: string): string {
	return createHash("sha256").update(raw, "utf-8").digest("hex");
}

scimTokensRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const tokens = await prisma.scim_tokens.findMany({
		orderBy: { created_at: "desc" },
	});
	return c.json(tokens.map(serializeScimToken));
});

scimTokensRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const body = await parsePydanticJsonBody(c, ScimTokenCreateSchema);

	const raw = generateToken();
	const row = await prisma.scim_tokens.create({
		data: {
			name: body.name,
			token_hash: hashToken(raw),
			created_by: user.id,
		},
	});
	return c.json(serializeScimTokenCreated(row, raw), 201);
});

scimTokensRouter.delete("/:tokenId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const tokenId = Number(c.req.param("tokenId"));

	const row = await prisma.scim_tokens.findUnique({ where: { id: tokenId } });
	if (!row) {
		throw new HttpError(404, "Token not found");
	}
	await prisma.scim_tokens.delete({ where: { id: row.id } });
	return c.body(null, 204);
});
