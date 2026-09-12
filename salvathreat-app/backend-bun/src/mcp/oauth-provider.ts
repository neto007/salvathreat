/**
 * Port of `backend/app/mcp/oauth_provider.py`'s `SalvaThreatOAuthProvider`.
 *
 * Backs the /mcp OAuth 2.1 authorization-server flow with the same
 * Postgres-persisted clients/codes/tokens (`mcp_oauth_clients`,
 * `mcp_pending_authorizations`, `mcp_authorization_codes`,
 * `mcp_access_tokens`, `mcp_refresh_tokens` — already in `prisma/schema.prisma`),
 * and hands the browser off to our own login/consent page
 * (`src/mcp/oauth-ui.ts`) instead of a third-party IdP, exactly like Python.
 *
 * `loadAccessToken` also accepts the pre-existing v1 static bearer tokens
 * (`ta_` API tokens and JWTs, via `resolveUserFromBearer`) so nothing that
 * already works today breaks when this OAuth flow ships — same as Python.
 */
import { createHash, randomBytes } from "node:crypto";
import { ExpiredApiToken, resolveUserFromBearer } from "../auth/dependencies";
import { decryptSecret, encryptSecret } from "../auth/secrets";
import { prisma } from "../database";

export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const AUTH_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const PENDING_AUTHZ_TTL_MS = 10 * 60 * 1000; // 10 minutes

/** client_id attributed to tokens resolved via the legacy static-token fallback. */
export const LEGACY_CLIENT_ID = "legacy-static-token";

export function hashToken(raw: string): string {
	return createHash("sha256").update(raw, "utf-8").digest("hex");
}

export function randomToken(nbytes = 32): string {
	return randomBytes(nbytes).toString("base64url");
}

export interface OAuthClientInfo {
	client_id: string;
	client_secret: string | null;
	client_id_issued_at: number | null;
	client_secret_expires_at: number | null;
	redirect_uris: string[];
	token_endpoint_auth_method: string;
	grant_types: string[];
	response_types: string[];
	scope: string | null;
	client_name: string | null;
}

export interface AuthorizationParams {
	state: string | null;
	scopes: string[];
	codeChallenge: string;
	redirectUri: string;
	redirectUriProvidedExplicitly: boolean;
	resource: string | null;
}

export interface LoadedAuthorizationCode {
	code: string;
	scopes: string[];
	expiresAt: number; // seconds since epoch
	clientId: string;
	codeChallenge: string;
	redirectUri: string;
	redirectUriProvidedExplicitly: boolean;
	resource: string | null;
	subject: string;
}

export interface LoadedRefreshToken {
	token: string;
	clientId: string;
	scopes: string[];
	expiresAt: number | null; // seconds since epoch
	subject: string;
}

export interface AccessTokenInfo {
	token: string;
	clientId: string;
	scopes: string[];
	expiresAt: number | null; // seconds since epoch
	subject: string | null;
}

export interface OAuthTokenResponse {
	access_token: string;
	token_type: "Bearer";
	expires_in: number;
	scope: string;
	refresh_token: string;
}

function clientFromRow(row: {
	client_id: string;
	client_secret_encrypted: string | null;
	client_id_issued_at: number | null;
	client_secret_expires_at: number | null;
	redirect_uris: unknown;
	token_endpoint_auth_method: string;
	grant_types: unknown;
	response_types: unknown;
	scope: string | null;
	client_name: string | null;
}): OAuthClientInfo {
	return {
		client_id: row.client_id,
		client_secret: row.client_secret_encrypted
			? decryptSecret(row.client_secret_encrypted)
			: null,
		client_id_issued_at: row.client_id_issued_at,
		client_secret_expires_at: row.client_secret_expires_at,
		redirect_uris: row.redirect_uris as string[],
		token_endpoint_auth_method: row.token_endpoint_auth_method,
		grant_types: row.grant_types as string[],
		response_types: row.response_types as string[],
		scope: row.scope,
		client_name: row.client_name,
	};
}

export async function getClient(
	clientId: string,
): Promise<OAuthClientInfo | null> {
	const row = await prisma.mcp_oauth_clients.findUnique({
		where: { client_id: clientId },
	});
	return row ? clientFromRow(row) : null;
}

export async function registerClient(client: OAuthClientInfo): Promise<void> {
	await prisma.mcp_oauth_clients.create({
		data: {
			client_id: client.client_id,
			client_secret_encrypted: client.client_secret
				? encryptSecret(client.client_secret)
				: null,
			client_secret_expires_at: client.client_secret_expires_at,
			redirect_uris: client.redirect_uris,
			token_endpoint_auth_method: client.token_endpoint_auth_method,
			grant_types: client.grant_types,
			response_types: client.response_types,
			scope: client.scope,
			client_name: client.client_name,
			client_id_issued_at: client.client_id_issued_at,
		},
	});
}

/** Port of `authorize()` — stashes the validated request, hands back the login-page URL. */
export async function authorize(
	client: OAuthClientInfo,
	params: AuthorizationParams,
): Promise<string> {
	const pending = await prisma.mcp_pending_authorizations.create({
		data: {
			id: randomToken(32),
			client_id: client.client_id,
			redirect_uri: params.redirectUri,
			redirect_uri_provided_explicitly: params.redirectUriProvidedExplicitly,
			scopes: params.scopes,
			code_challenge: params.codeChallenge,
			resource: params.resource,
			state: params.state,
			expires_at: new Date(Date.now() + PENDING_AUTHZ_TTL_MS),
		},
	});
	return `/oauth/login?req=${encodeURIComponent(pending.id)}`;
}

export async function loadAuthorizationCode(
	authorizationCode: string,
): Promise<LoadedAuthorizationCode | null> {
	const row = await prisma.mcp_authorization_codes.findUnique({
		where: { code: authorizationCode },
	});
	if (!row || row.used) return null;
	return {
		code: row.code,
		scopes: row.scopes as string[],
		expiresAt: Math.floor(row.expires_at.getTime() / 1000),
		clientId: row.client_id,
		codeChallenge: row.code_challenge,
		redirectUri: row.redirect_uri,
		redirectUriProvidedExplicitly: row.redirect_uri_provided_explicitly,
		resource: row.resource,
		subject: row.subject,
	};
}

export async function exchangeAuthorizationCode(
	client: OAuthClientInfo,
	authorizationCode: LoadedAuthorizationCode,
): Promise<OAuthTokenResponse> {
	const updated = await prisma.mcp_authorization_codes.updateMany({
		where: { code: authorizationCode.code, used: false },
		data: { used: true },
	});
	if (updated.count === 0) {
		throw new TokenError("invalid_grant", "authorization code already used");
	}

	const accessToken = randomToken(32);
	const refreshToken = randomToken(32);
	const now = Date.now();

	await prisma.mcp_access_tokens.create({
		data: {
			token_hash: hashToken(accessToken),
			client_id: client.client_id,
			subject: authorizationCode.subject,
			scopes: authorizationCode.scopes,
			expires_at: new Date(now + ACCESS_TOKEN_TTL_MS),
		},
	});
	await prisma.mcp_refresh_tokens.create({
		data: {
			token_hash: hashToken(refreshToken),
			client_id: client.client_id,
			subject: authorizationCode.subject,
			scopes: authorizationCode.scopes,
			expires_at: new Date(now + REFRESH_TOKEN_TTL_MS),
		},
	});

	return {
		access_token: accessToken,
		token_type: "Bearer",
		expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
		scope: authorizationCode.scopes.join(" "),
		refresh_token: refreshToken,
	};
}

export async function loadRefreshToken(
	refreshToken: string,
): Promise<LoadedRefreshToken | null> {
	const row = await prisma.mcp_refresh_tokens.findUnique({
		where: { token_hash: hashToken(refreshToken) },
	});
	if (!row || row.revoked) return null;
	return {
		token: refreshToken,
		clientId: row.client_id,
		scopes: row.scopes as string[],
		expiresAt: row.expires_at
			? Math.floor(row.expires_at.getTime() / 1000)
			: null,
		subject: row.subject,
	};
}

export async function exchangeRefreshToken(
	client: OAuthClientInfo,
	refreshToken: LoadedRefreshToken,
	scopes: string[],
): Promise<OAuthTokenResponse> {
	const updated = await prisma.mcp_refresh_tokens.updateMany({
		where: { token_hash: hashToken(refreshToken.token), revoked: false },
		data: { revoked: true },
	});
	if (updated.count === 0) {
		throw new TokenError("invalid_grant", "refresh token no longer valid");
	}

	const newAccessToken = randomToken(32);
	const newRefreshToken = randomToken(32);
	const now = Date.now();

	await prisma.mcp_access_tokens.create({
		data: {
			token_hash: hashToken(newAccessToken),
			client_id: client.client_id,
			subject: refreshToken.subject,
			scopes,
			expires_at: new Date(now + ACCESS_TOKEN_TTL_MS),
		},
	});
	await prisma.mcp_refresh_tokens.create({
		data: {
			token_hash: hashToken(newRefreshToken),
			client_id: client.client_id,
			subject: refreshToken.subject,
			scopes,
			expires_at: new Date(now + REFRESH_TOKEN_TTL_MS),
		},
	});

	return {
		access_token: newAccessToken,
		token_type: "Bearer",
		expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
		scope: scopes.join(" "),
		refresh_token: newRefreshToken,
	};
}

export async function loadAccessToken(
	token: string,
): Promise<AccessTokenInfo | null> {
	const row = await prisma.mcp_access_tokens.findUnique({
		where: { token_hash: hashToken(token) },
	});
	if (row) {
		if (row.expires_at && row.expires_at < new Date()) return null;
		return {
			token,
			clientId: row.client_id,
			scopes: row.scopes as string[],
			expiresAt: row.expires_at
				? Math.floor(row.expires_at.getTime() / 1000)
				: null,
			subject: row.subject,
		};
	}

	// Legacy fallback: ta_ API tokens and JWTs minted before this OAuth flow
	// existed keep working against /mcp.
	let user: Awaited<ReturnType<typeof resolveUserFromBearer>>;
	try {
		user = await resolveUserFromBearer(token);
	} catch (err) {
		if (err instanceof ExpiredApiToken) return null;
		throw err;
	}
	if (!user) return null;
	return {
		token,
		clientId: LEGACY_CLIENT_ID,
		scopes: ["mcp"],
		expiresAt: null,
		subject: String(user.id),
	};
}

export async function revokeToken(
	token:
		| { kind: "access"; value: AccessTokenInfo }
		| { kind: "refresh"; value: LoadedRefreshToken },
): Promise<void> {
	if (token.kind === "access") {
		await prisma.mcp_access_tokens.deleteMany({
			where: { token_hash: hashToken(token.value.token) },
		});
	} else {
		await prisma.mcp_refresh_tokens.updateMany({
			where: { token_hash: hashToken(token.value.token) },
			data: { revoked: true },
		});
	}
}

export type TokenErrorCode =
	| "invalid_request"
	| "invalid_client"
	| "invalid_grant"
	| "unauthorized_client"
	| "unsupported_grant_type"
	| "invalid_scope";

export class TokenError extends Error {
	constructor(
		public readonly error: TokenErrorCode,
		public readonly errorDescription?: string,
	) {
		super(errorDescription ?? error);
	}
}

export type AuthorizationErrorCode =
	| "invalid_request"
	| "unauthorized_client"
	| "access_denied"
	| "unsupported_response_type"
	| "invalid_scope"
	| "server_error"
	| "temporarily_unavailable";

export class AuthorizeError extends Error {
	constructor(
		public readonly error: AuthorizationErrorCode,
		public readonly errorDescription?: string,
	) {
		super(errorDescription ?? error);
	}
}

export type RegistrationErrorCode =
	| "invalid_redirect_uri"
	| "invalid_client_metadata"
	| "invalid_software_statement"
	| "unapproved_software_statement";

export class RegistrationError extends Error {
	constructor(
		public readonly error: RegistrationErrorCode,
		public readonly errorDescription?: string,
	) {
		super(errorDescription ?? error);
	}
}
