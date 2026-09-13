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
 * Rate limiting on `/login` and `/ldap/{provider}/login` (`@limiter.limit
 * ("10/minute")` in the now-retired Python source) — see `auth/rate-limit
 * .ts`. From-scratch in-memory implementation, not a port: the Python
 * backend is gone, so there's nothing left to keep byte-for-byte parity
 * with.
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import * as client from "openid-client";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { createAccessToken } from "../auth/jwt";
import { getPasswordHash, verifyPassword } from "../auth/password";
import { rateLimit } from "../auth/rate-limit";
import { decryptSecret, encryptSecret } from "../auth/secrets";
import {
	generateRecoveryCode,
	generateTotpSecret,
	totpAuthUrl,
	verifyTotp,
} from "../auth/totp";
import { settings } from "../config";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	LDAPLoginRequestSchema,
	LoginRequestSchema,
	MfaConfirmRequestSchema,
	MfaDisableRequestSchema,
	MfaVerifyRequestSchema,
} from "../schemas/auth";
import { serializeUser } from "../schemas/user";
import {
	authenticateLdapUser,
	LDAPAuthenticationError,
	LDAPUnavailableError,
} from "../services/ldap";
import { parseJsonBody } from "../validate";

/** Matches the Python source's `@limiter.limit("10/minute")` on the two brute-forceable login endpoints. */
const LOGIN_RATE_LIMIT = rateLimit(10, 60_000);

/** Ten one-time recovery codes issued at MFA confirm time — same count as the reference platform. */
const MFA_RECOVERY_CODE_COUNT = 10;
/** How many guesses one obtained login challenge is worth before it is discarded and a fresh password entry is required. */
const MFA_MAX_ATTEMPTS = 5;
const MFA_CHALLENGE_TTL_MINUTES = 5;

export const authRouter = new Hono<AppEnv>();

authRouter.post("/register", () => {
	// Public registration is disabled — users must be invited.
	throw new HttpError(
		403,
		"Direct registration is disabled. Please use an invitation link from an administrator.",
	);
});

authRouter.post("/login", LOGIN_RATE_LIMIT, async (c) => {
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

	// Bun-only addition (MFA/TOTP) — no Python equivalent to port. A password
	// match is no longer sufficient on its own for an MFA-enabled account:
	// issue a short-lived challenge instead of a session token, and make the
	// caller complete it via POST /mfa/verify.
	const mfa = await prisma.user_mfa.findUnique({ where: { user_id: user.id } });
	if (mfa?.enabled) {
		await prisma.mfa_challenges.deleteMany({
			where: {
				created_at: {
					lt: new Date(Date.now() - MFA_CHALLENGE_TTL_MINUTES * 60_000),
				},
			},
		});
		const challenge = randomBytes(32).toString("base64url");
		await prisma.mfa_challenges.create({
			data: { challenge, user_id: user.id },
		});
		return c.json({ mfa_required: true, mfa_challenge: challenge });
	}

	const accessToken = await createAccessToken({ sub: String(user.id) });
	return c.json({ access_token: accessToken, token_type: "bearer" });
});

authRouter.get("/me", requireAuth, async (c) => {
	const user = getCurrentUser(c);
	const mfa = await prisma.user_mfa.findUnique({ where: { user_id: user.id } });
	return c.json({ ...serializeUser(user), mfa_enabled: mfa?.enabled ?? false });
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

authRouter.post("/ldap/:providerName/login", LOGIN_RATE_LIMIT, async (c) => {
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
			throw new HttpError(403, "LDAP user is not provisioned in SalvaThreat");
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

// ---------------------------------------------------------------------------
// MFA (TOTP) — Bun-only addition, no Python equivalent to port. Modeled on
// the reference platform's Go implementation: four endpoints, setup/confirm/
// disable behind a bearer token, verify public (that is what it produces,
// not what it requires) — see ../auth/totp.ts for the algorithm itself.
// ---------------------------------------------------------------------------

authRouter.post("/mfa/setup", requireAuth, async (c) => {
	const currentUser = getCurrentUser(c);

	const existing = await prisma.user_mfa.findUnique({
		where: { user_id: currentUser.id },
	});
	if (existing?.enabled) {
		throw new HttpError(
			409,
			"MFA is already enabled — disable it before setting up again",
		);
	}

	const secret = generateTotpSecret();
	await prisma.user_mfa.upsert({
		where: { user_id: currentUser.id },
		create: {
			user_id: currentUser.id,
			secret: encryptSecret(secret),
			enabled: false,
		},
		update: {
			secret: encryptSecret(secret),
			enabled: false,
			last_used_step: 0n,
		},
	});

	return c.json({
		secret,
		otpauth_url: totpAuthUrl(currentUser.email, secret),
	});
});

authRouter.post("/mfa/confirm", requireAuth, async (c) => {
	const currentUser = getCurrentUser(c);
	const body = await parseJsonBody(c, MfaConfirmRequestSchema);

	const mfa = await prisma.user_mfa.findUnique({
		where: { user_id: currentUser.id },
	});
	if (!mfa) {
		throw new HttpError(400, "Call POST /mfa/setup first");
	}
	if (mfa.enabled) {
		throw new HttpError(409, "MFA is already confirmed");
	}

	const secret = decryptSecret(mfa.secret);
	const result = verifyTotp(secret, body.code, new Date(), 0n);
	if (!result.ok) {
		throw new HttpError(401, "Invalid code");
	}

	// Ten one-time recovery codes, generated and returned NOW and only
	// now — like an API token's plaintext, this is the one response that
	// will ever carry them; every later read gets only bcrypt hashes back.
	const codes: string[] = [];
	await prisma.$transaction(async (tx) => {
		await tx.user_mfa.update({
			where: { user_id: currentUser.id },
			data: {
				enabled: true,
				confirmed_at: new Date(),
				last_used_step: result.step,
			},
		});
		await tx.user_mfa_recovery_codes.deleteMany({
			where: { user_id: currentUser.id },
		});
		for (let i = 0; i < MFA_RECOVERY_CODE_COUNT; i++) {
			const raw = generateRecoveryCode();
			codes.push(raw);
			await tx.user_mfa_recovery_codes.create({
				data: {
					user_id: currentUser.id,
					code_hash: await getPasswordHash(raw),
				},
			});
		}
	});

	return c.json({ enabled: true, recovery_codes: codes });
});

authRouter.post("/mfa/disable", requireAuth, async (c) => {
	const currentUser = getCurrentUser(c);
	const body = await parseJsonBody(c, MfaDisableRequestSchema);

	let proved = false;
	if (body.password) {
		const row = await prisma.users.findUnique({
			where: { id: currentUser.id },
		});
		proved = !!(
			row?.hashed_password &&
			(await verifyPassword(body.password, row.hashed_password))
		);
	}
	if (!proved && body.code) {
		const mfa = await prisma.user_mfa.findUnique({
			where: { user_id: currentUser.id, enabled: true },
		});
		if (mfa) {
			const secret = decryptSecret(mfa.secret);
			proved = verifyTotp(secret, body.code, new Date(), mfa.last_used_step).ok;
		}
	}
	if (!proved) {
		throw new HttpError(401, "Invalid password or code");
	}

	const deleted = await prisma.$transaction(async (tx) => {
		await tx.user_mfa_recovery_codes.deleteMany({
			where: { user_id: currentUser.id },
		});
		return tx.user_mfa.deleteMany({ where: { user_id: currentUser.id } });
	});
	if (deleted.count === 0) {
		throw new HttpError(404, "MFA is not enabled");
	}

	return c.body(null, 204);
});

/**
 * POST /mfa/verify — PUBLIC (no bearer token: that is what this endpoint
 * produces, not what it requires). The other half of POST /login for an
 * account with MFA enabled.
 */
authRouter.post("/mfa/verify", async (c) => {
	const body = await parseJsonBody(c, MfaVerifyRequestSchema);

	const result = await prisma.$transaction(async (tx) => {
		// FOR UPDATE: two concurrent requests presenting the same challenge
		// (a doubled network retry, or an actual attacker racing a
		// legitimate attempt) must not both read `attempts` as N and both
		// write N+1 — the row lock serializes them so the second one sees
		// the first one's increment.
		// The interval literal below must stay a literal 5 minutes, not a
		// `${MFA_CHALLENGE_TTL_MINUTES}` substitution: Prisma's $queryRaw
		// tag turns every `${}` into a bound parameter ($1, $2, ...)
		// regardless of surrounding quotes, and Postgres does NOT expand a
		// placeholder token found inside a quoted string literal — it would
		// send the literal text "$1 minutes" to `interval` and fail to
		// parse. MFA_CHALLENGE_TTL_MINUTES stays the single source of truth
		// for the sibling `deleteMany` sweep above, in plain JS.
		const rows = await tx.$queryRaw<{ user_id: number; attempts: number }[]>`
			SELECT user_id, attempts FROM mfa_challenges
			WHERE challenge = ${body.mfa_challenge}
			  AND created_at > now() - interval '5 minutes'
			FOR UPDATE
		`;
		const challengeRow = rows[0];
		if (!challengeRow) {
			return {
				ok: false as const,
				status: 400,
				message: "Invalid or expired mfa_challenge",
			};
		}

		if (challengeRow.attempts >= MFA_MAX_ATTEMPTS) {
			await tx.mfa_challenges.delete({
				where: { challenge: body.mfa_challenge },
			});
			return {
				ok: false as const,
				status: 429,
				message: "Too many attempts — please log in again",
			};
		}

		const mfa = await tx.user_mfa.findUnique({
			where: { user_id: challengeRow.user_id, enabled: true },
		});
		if (!mfa) {
			// The challenge existed (so login believed MFA was enabled a
			// moment ago) but the row is gone now — the only realistic way
			// there is a disable-mid-flow race. Not actually broken.
			await tx.mfa_challenges.delete({
				where: { challenge: body.mfa_challenge },
			});
			return {
				ok: false as const,
				status: 400,
				message: "MFA is no longer enabled for this account",
			};
		}

		const secret = decryptSecret(mfa.secret);
		let verified = false;
		const totpResult = verifyTotp(
			secret,
			body.code,
			new Date(),
			mfa.last_used_step,
		);
		if (totpResult.ok) {
			await tx.user_mfa.update({
				where: { user_id: challengeRow.user_id },
				data: { last_used_step: totpResult.step },
			});
			verified = true;
		} else {
			// Fall back to a recovery code — compared one at a time against
			// every UNUSED hash this user holds (at most ten, so a handful
			// of bcrypt comparisons, not a scan of anything large).
			const codes = await tx.user_mfa_recovery_codes.findMany({
				where: { user_id: challengeRow.user_id, used_at: null },
			});
			for (const rc of codes) {
				if (await verifyPassword(body.code, rc.code_hash)) {
					await tx.user_mfa_recovery_codes.update({
						where: { id: rc.id },
						data: { used_at: new Date() },
					});
					verified = true;
					break;
				}
			}
		}

		if (!verified) {
			// Wrong code: the challenge SURVIVES, with one more attempt
			// spent — see MFA_MAX_ATTEMPTS above for why it cannot survive
			// forever.
			await tx.mfa_challenges.update({
				where: { challenge: body.mfa_challenge },
				data: { attempts: { increment: 1 } },
			});
			return { ok: false as const, status: 401, message: "Invalid code" };
		}

		// Success: single-use from here.
		await tx.mfa_challenges.delete({
			where: { challenge: body.mfa_challenge },
		});
		return { ok: true as const, userId: challengeRow.user_id };
	});

	if (!result.ok) {
		throw new HttpError(result.status, result.message);
	}

	const accessToken = await createAccessToken({ sub: String(result.userId) });
	return c.json({ access_token: accessToken, token_type: "bearer" });
});
