/**
 * Port of `backend/app/routers/auth.py` — local login, disabled
 * self-registration, `/me`, and LDAP/AD login (Fase 7). OIDC login/callback
 * is not ported yet (needs a session-backed state/nonce flow and a real IdP
 * to verify against — see docs/bun-migration-plan.md Fase 7).
 *
 * Rate limiting (`@limiter.limit("10/minute")` on `/login` and
 * `/ldap/{provider}/login` in Python) is a known, already-documented gap —
 * not implemented anywhere in backend-bun yet (Fase 11 of the plan) — so
 * its absence here is consistent with the rest of the app, not a new
 * inconsistency introduced by this file.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { createAccessToken } from "../auth/jwt";
import { verifyPassword } from "../auth/password";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import { LDAPLoginRequestSchema, LoginRequestSchema } from "../schemas/auth";
import { serializeUser } from "../schemas/user";
import {
	authenticateLdapUser,
	LDAPAuthenticationError,
	LDAPUnavailableError,
} from "../services/ldap";
import { parseJsonBody } from "../validate";

export const authRouter = new Hono<AppEnv>();

authRouter.post("/register", () => {
	// Public registration is disabled — users must be invited.
	throw new HttpError(
		403,
		"Direct registration is disabled. Please use an invitation link from an administrator.",
	);
});

authRouter.post("/login", async (c) => {
	const loginData = await parseJsonBody(c, LoginRequestSchema);

	const user = await prisma.users.findUnique({
		where: { email: loginData.email },
	});

	if (
		!user ||
		user.ldap_provider !== null ||
		!user.hashed_password ||
		!(await verifyPassword(loginData.password, user.hashed_password))
	) {
		throw new HttpError(401, "Incorrect email or password", {
			"WWW-Authenticate": "Bearer",
		});
	}

	if (!user.is_active) {
		throw new HttpError(400, "Inactive user account");
	}

	const accessToken = await createAccessToken({ sub: String(user.id) });
	return c.json({ access_token: accessToken, token_type: "bearer" });
});

authRouter.get("/me", requireAuth, (c) => {
	const user = getCurrentUser(c);
	return c.json(serializeUser(user));
});

// ---------------------------------------------------------------------------
// LDAP / Active Directory login
// ---------------------------------------------------------------------------

authRouter.get("/ldap/providers", async (c) => {
	const providers = await prisma.ldap_providers.findMany({
		where: { is_enabled: true },
		orderBy: { display_name: "asc" },
		select: { name: true, display_name: true },
	});
	return c.json(
		providers.map((p) => ({ name: p.name, display_name: p.display_name })),
	);
});

/** Port of `_available_username` — append `-2`, `-3`, ... until the candidate is free, truncated to 90 chars total. */
async function availableUsername(
	preferred: string,
	providerName: string,
): Promise<string> {
	const base = (preferred.trim() || `ldap-${providerName}`).slice(0, 90);
	let candidate = base;
	let suffix = 1;
	while (await prisma.users.findFirst({ where: { username: candidate } })) {
		suffix += 1;
		candidate = `${base.slice(0, 90 - String(suffix).length)}-${suffix}`;
	}
	return candidate;
}

authRouter.post("/ldap/:providerName/login", async (c) => {
	const providerName = c.req.param("providerName");
	const body = await parseJsonBody(c, LDAPLoginRequestSchema);

	const provider = await prisma.ldap_providers.findFirst({
		where: { name: providerName, is_enabled: true },
	});
	if (!provider) {
		throw new HttpError(
			404,
			`LDAP provider '${providerName}' is not configured or disabled`,
		);
	}

	let identity: Awaited<ReturnType<typeof authenticateLdapUser>>;
	try {
		identity = await authenticateLdapUser(
			provider,
			body.username,
			body.password,
		);
	} catch (err) {
		if (err instanceof LDAPAuthenticationError) {
			throw new HttpError(401, err.message, { "WWW-Authenticate": "Bearer" });
		}
		if (err instanceof LDAPUnavailableError) {
			throw new HttpError(503, err.message);
		}
		throw err;
	}

	let user = await prisma.users.findFirst({
		where: { ldap_provider: provider.name, ldap_dn: identity.dn },
	});
	if (!user) {
		user = await prisma.users.findFirst({ where: { email: identity.email } });
	}

	if (!user) {
		if (!provider.auto_create_users) {
			throw new HttpError(403, "LDAP user is not provisioned in ThreatAtlas");
		}
		user = await prisma.users.create({
			data: {
				email: identity.email,
				username: await availableUsername(identity.username, provider.name),
				full_name: identity.fullName,
				hashed_password: null,
				is_active: true,
				is_superuser: false,
				role: "standard",
				ldap_provider: provider.name,
				ldap_dn: identity.dn,
			},
		});
	} else {
		if (user.ldap_provider !== null && user.ldap_provider !== provider.name) {
			throw new HttpError(409, "Account is linked to another LDAP provider");
		}
		if (user.ldap_provider === provider.name && user.ldap_dn !== identity.dn) {
			throw new HttpError(409, "Account is linked to another LDAP identity");
		}
		user = await prisma.users.update({
			where: { id: user.id },
			data: {
				ldap_provider: provider.name,
				ldap_dn: identity.dn,
				full_name: identity.fullName,
			},
		});
	}

	if (!user.is_active) {
		throw new HttpError(400, "Inactive user account");
	}

	const accessToken = await createAccessToken({ sub: String(user.id) });
	return c.json({ access_token: accessToken, token_type: "bearer" });
});
