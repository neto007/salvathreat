/**
 * Port of `backend/app/routers/auth.py` — local login, disabled
 * self-registration, `/me`, LDAP/AD login (Fase 7), and generic OIDC SSO
 * login/callback.
 *
 * OIDC state/nonce handling: Python stores these in Starlette's
 * `SessionMiddleware` cookie (a single itsdangerous-signed cookie holding
 * arbitrary session data, added in `main.py` specifically "required by
 * Authlib to hold OIDC state/nonce between the authorize redirect and the
 * callback"). That cookie never crosses backends or outlives one login
 * round-trip, so byte-for-byte cookie-format parity is not required — only
 * the same security properties (signed, httpOnly, same-site=lax, secure
 * unless DEBUG). Ported here as its own small signed cookie via
 * `hono/cookie`'s sign/verify helpers, keyed with the same `SECRET_KEY`.
 *
 * Rate limiting (`@limiter.limit("10/minute")` on `/login` and
 * `/ldap/{provider}/login` in Python) is a known, already-documented gap —
 * not implemented anywhere in backend-bun yet (Fase 11 of the plan) — so
 * its absence here is consistent with the rest of the app, not a new
 * inconsistency introduced by this file.
 */
import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import * as client from "openid-client";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { createAccessToken } from "../auth/jwt";
import { verifyPassword } from "../auth/password";
import { decryptSecret } from "../auth/secrets";
import { settings } from "../config";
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

// ---------------------------------------------------------------------------
// Generic OIDC SSO — provider list is DB-backed (managed via /api/sso/providers)
// ---------------------------------------------------------------------------

/** Port of `_get_enabled_provider`. */
async function getEnabledOidcProvider(name: string) {
	const provider = await prisma.oidc_providers.findFirst({
		where: { name, is_enabled: true },
	});
	if (!provider) {
		throw new HttpError(
			404,
			`OIDC provider '${name}' is not configured or disabled`,
		);
	}
	return provider;
}

/** Port of `_build_oauth_for` — discovers the IdP and builds an openid-client `Configuration`. */
async function buildOidcConfig(provider: {
	issuer: string;
	metadata_url: string | null;
	client_id: string;
	client_secret_encrypted: string;
}): Promise<client.Configuration> {
	const metadataUrl =
		provider.metadata_url ||
		`${provider.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
	const clientSecret = decryptSecret(provider.client_secret_encrypted);
	return client.discovery(
		new URL(metadataUrl),
		provider.client_id,
		clientSecret,
		undefined,
		// Keycloak/dev IdPs run over plain http; Authlib places no HTTPS
		// requirement on the token/metadata requests themselves (only the
		// session cookie is gated on `settings.debug`), so mirror that here
		// rather than hardcoding it.
		settings.debug ? { execute: [client.allowInsecureRequests] } : undefined,
	);
}

interface OidcStateCookie {
	state: string;
	nonce: string;
	provider: string;
}

const OIDC_COOKIE_NAME = "oidc_auth";

/** Best-effort mapping of openid-client's error taxonomy onto an Authlib-style `?error=` code. */
function oidcErrorCode(err: unknown): string {
	if (
		err instanceof client.AuthorizationResponseError ||
		err instanceof client.ResponseBodyError
	) {
		return err.error;
	}
	if (err instanceof client.ClientError) {
		const code = (err as { code?: string }).code;
		if (code === "OAUTH_STATE_MISMATCH" || code === "STATE_MISMATCH") {
			return "mismatching_state";
		}
		return "invalid_request";
	}
	return "invalid_request";
}

authRouter.get("/oidc/providers", async (c) => {
	const providers = await prisma.oidc_providers.findMany({
		where: { is_enabled: true },
		orderBy: { display_name: "asc" },
	});
	return c.json(
		providers.map((p) => ({
			name: p.name,
			display_name: p.display_name,
			login_url: `/api/auth/oidc/${p.name}/login`,
		})),
	);
});

authRouter.get("/oidc/:providerName/login", async (c) => {
	const providerName = c.req.param("providerName");
	const provider = await getEnabledOidcProvider(providerName);
	const config = await buildOidcConfig(provider);

	const state = client.randomState();
	const nonce = client.randomNonce();
	const redirectUri = `${new URL(c.req.url).origin}/api/auth/oidc/${provider.name}/callback`;

	await setSignedCookie(
		c,
		OIDC_COOKIE_NAME,
		JSON.stringify({
			state,
			nonce,
			provider: provider.name,
		} satisfies OidcStateCookie),
		settings.secretKey,
		{
			httpOnly: true,
			sameSite: "Lax",
			secure: !settings.debug,
			path: "/api/auth/oidc",
			maxAge: 300,
		},
	);

	const authorizationUrl = client.buildAuthorizationUrl(config, {
		client_id: provider.client_id,
		redirect_uri: redirectUri,
		response_type: "code",
		scope: provider.scopes,
		state,
		nonce,
	});
	return c.redirect(authorizationUrl.toString());
});

authRouter.get("/oidc/:providerName/callback", async (c) => {
	const providerName = c.req.param("providerName");
	const provider = await getEnabledOidcProvider(providerName);

	const raw = await getSignedCookie(c, settings.secretKey, OIDC_COOKIE_NAME);
	deleteCookie(c, OIDC_COOKIE_NAME, { path: "/api/auth/oidc" });
	let saved: OidcStateCookie | null = null;
	if (raw) {
		try {
			saved = JSON.parse(raw) as OidcStateCookie;
		} catch {
			saved = null;
		}
	}
	if (!saved || saved.provider !== provider.name) {
		return c.redirect(`${settings.frontendUrl}/login?error=mismatching_state`);
	}

	const config = await buildOidcConfig(provider);

	let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
	try {
		tokens = await client.authorizationCodeGrant(config, new URL(c.req.url), {
			expectedState: saved.state,
			expectedNonce: saved.nonce,
		});
	} catch (err) {
		return c.redirect(
			`${settings.frontendUrl}/login?error=${oidcErrorCode(err)}`,
		);
	}

	let claims = tokens.claims();
	if (!claims) {
		const userinfo = await client.fetchUserInfo(
			config,
			tokens.access_token,
			client.skipSubjectCheck,
		);
		claims = userinfo as unknown as NonNullable<typeof claims>;
	}

	const email = typeof claims.email === "string" ? claims.email : undefined;
	if (!email) {
		throw new HttpError(400, "IdP did not return an email claim");
	}
	const givenName =
		typeof claims.given_name === "string" ? claims.given_name : "";
	const familyName =
		typeof claims.family_name === "string" ? claims.family_name : "";
	const fullName =
		(typeof claims.name === "string" && claims.name) ||
		[givenName, familyName].filter(Boolean).join(" ") ||
		email;

	let user = await prisma.users.findUnique({ where: { email } });
	if (!user) {
		user = await prisma.users.create({
			data: {
				email,
				username: email,
				full_name: fullName,
				hashed_password: null,
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
	}

	if (!user.is_active) {
		return c.redirect(`${settings.frontendUrl}/login?error=inactive_account`);
	}

	const accessToken = await createAccessToken({ sub: String(user.id) });
	return c.redirect(
		`${settings.frontendUrl}/auth/callback?token=${accessToken}`,
	);
});
