/**
 * Port of `backend/app/auth/dependencies.py`.
 *
 * Authenticates via JWT or long-lived API token (`ta_` prefix), same
 * fallback order as the Python `resolve_user_from_bearer`. Exposed as a Hono
 * middleware (`requireAuth`) that stashes the resolved `AuthUser` on the
 * context, read back with `getCurrentUser(c)` — the Hono equivalent of a
 * FastAPI `Depends(get_current_user)` parameter.
 */
import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import { decodeAccessToken, InvalidToken } from "./jwt";
import type { AuthUser } from "./types";
import { computeEffectiveRole } from "./types";

function hashToken(raw: string): string {
	return createHash("sha256").update(raw, "utf-8").digest("hex");
}

export class ExpiredApiToken extends Error {}

function toAuthUser(row: {
	id: number;
	email: string;
	username: string;
	full_name: string | null;
	is_active: boolean;
	role: AuthUser["role"];
	ldap_provider: string | null;
	created_at: Date;
	locale: string;
	user_groups: { groups: { role: AuthUser["role"] } }[];
}): AuthUser {
	const groupRoles = row.user_groups.map((ug) => ug.groups.role);
	return {
		id: row.id,
		email: row.email,
		username: row.username,
		fullName: row.full_name,
		isActive: row.is_active,
		role: row.role,
		effectiveRole: computeEffectiveRole(row.role, groupRoles),
		ldapProvider: row.ldap_provider,
		createdAt: row.created_at,
		locale: row.locale,
	};
}

const userWithGroupsInclude = {
	user_groups: { include: { groups: true } },
} as const;

/**
 * Resolve an `AuthUser` from a raw bearer token (JWT or `ta_` API token).
 * Returns null if missing/invalid/inactive-user. Throws `ExpiredApiToken` for
 * a recognized-but-expired `ta_` token.
 */
export async function resolveUserFromBearer(
	raw: string,
): Promise<AuthUser | null> {
	// ── Try JWT first ──────────────────────────────────────────────────────
	try {
		const payload = await decodeAccessToken(raw);
		const sub = payload.sub;
		if (sub === undefined || sub === null) return null;
		const userId = Number(sub);
		if (!Number.isInteger(userId)) return null;
		const user = await prisma.users.findUnique({
			where: { id: userId },
			include: userWithGroupsInclude,
		});
		if (!user || !user.is_active) return null;
		return toAuthUser(user);
	} catch (err) {
		if (!(err instanceof InvalidToken)) throw err;
	}

	// ── Fall back to API token (ta_ prefix) ────────────────────────────────
	if (raw.startsWith("ta_")) {
		const tokenRow = await prisma.api_tokens.findUnique({
			where: { token_hash: hashToken(raw) },
		});
		if (!tokenRow) return null;
		if (tokenRow.expires_at && tokenRow.expires_at < new Date()) {
			throw new ExpiredApiToken();
		}
		const user = await prisma.users.findUnique({
			where: { id: tokenRow.user_id },
			include: userWithGroupsInclude,
		});
		if (!user || !user.is_active) return null;
		// Stamp last use (best-effort, don't fail the request on error).
		await prisma.api_tokens
			.update({
				where: { id: tokenRow.id },
				data: { last_used_at: new Date() },
			})
			.catch(() => {});
		return toAuthUser(user);
	}

	return null;
}

const AUTH_USER_KEY = "authUser";

/**
 * Hono middleware: authenticate via JWT or API token.
 * Mirrors FastAPI's `HTTPBearer()` + `get_current_user` combination,
 * including its exact error strings (captured live from the Python backend).
 */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
	const authHeader = c.req.header("authorization");
	const match = authHeader?.match(/^Bearer (.+)$/i);
	if (!match) {
		throw new HttpError(401, "Not authenticated");
	}

	let user: AuthUser | null;
	try {
		user = await resolveUserFromBearer(match[1]!);
	} catch (err) {
		if (err instanceof ExpiredApiToken) {
			throw new HttpError(401, "API token has expired", {
				"WWW-Authenticate": "Bearer",
			});
		}
		throw err;
	}

	if (!user) {
		throw new HttpError(401, "Could not validate credentials", {
			"WWW-Authenticate": "Bearer",
		});
	}

	c.set(AUTH_USER_KEY, user);
	await next();
};

/** Read back the user set by `requireAuth`. Use inside any route behind that middleware. */
export function getCurrentUser(c: Context<AppEnv>): AuthUser {
	const user = c.get(AUTH_USER_KEY) as AuthUser | undefined;
	if (!user) {
		throw new Error("getCurrentUser() called without requireAuth middleware");
	}
	return user;
}

/** Port of `get_current_active_user` — same 400, not 401, on an inactive account. */
export function requireActiveUser(c: Context<AppEnv>): AuthUser {
	const user = getCurrentUser(c);
	if (!user.isActive) {
		throw new HttpError(400, "Inactive user");
	}
	return user;
}
