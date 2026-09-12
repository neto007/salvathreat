/**
 * Port of the Python `mcp` SDK's OAuth 2.1 Starlette routes (authorize.py,
 * token.py, register.py, revoke.py, metadata.py) as plain Hono routes,
 * backed by `oauth-provider.ts`. The Python side gets this router for free
 * from `FastMCP(auth_server_provider=..., auth=AuthSettings(...))` — the
 * TS SDK's own auth router is Express-only, so this reimplements the
 * RFC 6749/7591/7636/8414/9728 behavior it documents directly against Hono's
 * Request/Response.
 *
 * Not byte-for-byte ported like the REST business-logic routers: this is
 * generic OAuth-infrastructure plumbing (error taxonomy, PKCE, dynamic
 * registration) rather than SalvaThreat domain logic, so correctness is
 * judged by RFC compliance and real MCP-client interop rather than
 * line-for-line parity with the Python handler source.
 */
import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { settings } from "../config";
import type { AppEnv } from "../hono-env";
import {
	type AuthorizationParams,
	AuthorizeError,
	authorize,
	exchangeAuthorizationCode,
	exchangeRefreshToken,
	getClient,
	loadAccessToken,
	loadAuthorizationCode,
	loadRefreshToken,
	type OAuthClientInfo,
	RegistrationError,
	randomToken,
	registerClient,
	revokeToken,
	TokenError,
} from "./oauth-provider";

export const mcpOauthRouter = new Hono<AppEnv>();

const SCOPE = "mcp";
const VALID_SCOPES = [SCOPE];
const DEFAULT_SCOPES = [SCOPE];
const CLIENT_SECRET_EXPIRY_SECONDS: number | null = null; // never expires, matches Python's default None

function noStore(): Record<string, string> {
	return { "Cache-Control": "no-store", Pragma: "no-cache" };
}

function constructRedirectUri(
	base: string,
	params: Record<string, string | undefined | null>,
): string {
	const url = new URL(base);
	for (const [k, v] of Object.entries(params)) {
		if (v !== undefined && v !== null) url.searchParams.append(k, v);
	}
	return url.toString();
}

function pkceChallengeFromVerifier(verifier: string): string {
	return createHash("sha256").update(verifier).digest("base64url");
}

// ── Discovery ────────────────────────────────────────────────────────────

mcpOauthRouter.get("/.well-known/oauth-authorization-server", (c) => {
	const base = settings.backendBaseUrl;
	return c.json(
		{
			issuer: base,
			authorization_endpoint: `${base}/authorize`,
			token_endpoint: `${base}/token`,
			registration_endpoint: `${base}/register`,
			revocation_endpoint: `${base}/revoke`,
			scopes_supported: VALID_SCOPES,
			response_types_supported: ["code"],
			response_modes_supported: ["query"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			token_endpoint_auth_methods_supported: [
				"client_secret_post",
				"client_secret_basic",
				"none",
			],
			code_challenge_methods_supported: ["S256"],
		},
		200,
		{ "Cache-Control": "public, max-age=3600" },
	);
});

mcpOauthRouter.get("/.well-known/oauth-protected-resource/mcp", (c) => {
	const base = settings.backendBaseUrl;
	return c.json(
		{
			resource: `${base}/mcp`,
			authorization_servers: [base],
			scopes_supported: VALID_SCOPES,
			bearer_methods_supported: ["header"],
		},
		200,
		{ "Cache-Control": "public, max-age=3600" },
	);
});

// ── /authorize ───────────────────────────────────────────────────────────

const RESPONSE_TYPE = "code";

mcpOauthRouter.on(["GET", "POST"], "/authorize", async (c) => {
	const params =
		c.req.method === "GET"
			? new URL(c.req.url).searchParams
			: new URLSearchParams(await c.req.text());

	let client: OAuthClientInfo | null = null;
	let redirectUri: string | null = null;
	const state: string | null = params.get("state");

	async function errorResponse(
		error: string,
		errorDescription: string | undefined,
		attemptLoadClient = true,
	): Promise<Response> {
		if (!client && attemptLoadClient) {
			const clientId = params.get("client_id");
			client = clientId ? await getClient(clientId) : null;
		}
		if (!redirectUri && client) {
			const raw = params.has("redirect_uri")
				? params.get("redirect_uri")
				: null;
			const validated = validateRedirectUri(client, raw);
			if (validated.ok) redirectUri = validated.uri;
		}
		const body = { error, error_description: errorDescription ?? null, state };
		if (redirectUri && client) {
			return c.redirect(
				constructRedirectUri(redirectUri, {
					error,
					error_description: errorDescription,
					state: state ?? undefined,
				}),
				302,
			);
		}
		return c.json(body, 400, noStore());
	}

	const clientId = params.get("client_id");
	const responseType = params.get("response_type");
	const codeChallenge = params.get("code_challenge");
	const codeChallengeMethod = params.get("code_challenge_method") || "S256";

	if (!clientId) {
		return errorResponse("invalid_request", "client_id is required", false);
	}
	if (responseType !== RESPONSE_TYPE) {
		return errorResponse(
			"unsupported_response_type",
			"response_type must be 'code'",
		);
	}
	if (!codeChallenge) {
		return errorResponse("invalid_request", "code_challenge is required");
	}
	if (codeChallengeMethod !== "S256") {
		return errorResponse(
			"invalid_request",
			"code_challenge_method must be S256",
		);
	}

	client = await getClient(clientId);
	if (!client) {
		return errorResponse(
			"invalid_request",
			`Client ID '${clientId}' not found`,
			false,
		);
	}

	const rawRedirectUri = params.has("redirect_uri")
		? params.get("redirect_uri")
		: null;
	const validated = validateRedirectUri(client, rawRedirectUri);
	if (!validated.ok) {
		return errorResponse("invalid_request", validated.error);
	}
	redirectUri = validated.uri;

	const scopeParam = params.get("scope");
	const scopeValidation = validateScope(client, scopeParam);
	if (!scopeValidation.ok) {
		return errorResponse("invalid_scope", scopeValidation.error);
	}

	const authParams: AuthorizationParams = {
		state,
		scopes: scopeValidation.scopes ?? DEFAULT_SCOPES,
		codeChallenge,
		redirectUri,
		redirectUriProvidedExplicitly: rawRedirectUri !== null,
		resource: params.get("resource"),
	};

	try {
		const location = await authorize(client, authParams);
		return c.redirect(location, 302);
	} catch (err) {
		if (err instanceof AuthorizeError) {
			return errorResponse(err.error, err.errorDescription);
		}
		throw err;
	}
});

function validateRedirectUri(
	client: OAuthClientInfo,
	redirectUri: string | null,
): { ok: true; uri: string } | { ok: false; error: string } {
	if (redirectUri !== null) {
		if (!client.redirect_uris.includes(redirectUri)) {
			return {
				ok: false,
				error: `Redirect URI '${redirectUri}' not registered for client`,
			};
		}
		return { ok: true, uri: redirectUri };
	}
	if (client.redirect_uris.length === 1) {
		return { ok: true, uri: client.redirect_uris[0] as string };
	}
	return {
		ok: false,
		error:
			"redirect_uri must be specified when client has multiple registered URIs",
	};
}

function validateScope(
	client: OAuthClientInfo,
	requestedScope: string | null,
): { ok: true; scopes: string[] | null } | { ok: false; error: string } {
	if (requestedScope === null) return { ok: true, scopes: null };
	const requested = requestedScope.split(" ").filter(Boolean);
	const allowed = client.scope ? client.scope.split(" ") : [];
	for (const scope of requested) {
		if (!allowed.includes(scope)) {
			return {
				ok: false,
				error: `Client was not registered with scope ${scope}`,
			};
		}
	}
	return { ok: true, scopes: requested };
}

// ── /token ───────────────────────────────────────────────────────────────

async function authenticateClientRequest(
	form: URLSearchParams,
	authHeader: string | undefined,
): Promise<
	{ ok: true; client: OAuthClientInfo } | { ok: false; error: string }
> {
	const clientId = form.get("client_id");
	if (!clientId) return { ok: false, error: "Missing client_id" };
	const client = await getClient(clientId);
	if (!client) return { ok: false, error: "Invalid client_id" };

	let requestClientSecret: string | null = null;
	if (client.token_endpoint_auth_method === "client_secret_basic") {
		if (!authHeader?.startsWith("Basic ")) {
			return {
				ok: false,
				error:
					"Missing or invalid Basic authentication in Authorization header",
			};
		}
		try {
			const decoded = Buffer.from(authHeader.slice(6), "base64").toString(
				"utf-8",
			);
			const sepIndex = decoded.indexOf(":");
			if (sepIndex < 0) throw new Error("bad format");
			const basicClientId = decodeURIComponent(decoded.slice(0, sepIndex));
			requestClientSecret = decodeURIComponent(decoded.slice(sepIndex + 1));
			if (basicClientId !== clientId) {
				return { ok: false, error: "Client ID mismatch in Basic auth" };
			}
		} catch {
			return { ok: false, error: "Invalid Basic authentication header" };
		}
	} else if (client.token_endpoint_auth_method === "client_secret_post") {
		requestClientSecret = form.get("client_secret");
	}

	if (client.client_secret) {
		if (!requestClientSecret)
			return { ok: false, error: "Client secret is required" };
		if (requestClientSecret !== client.client_secret) {
			return { ok: false, error: "Invalid client_secret" };
		}
	}
	return { ok: true, client };
}

mcpOauthRouter.post("/token", async (c) => {
	const form = new URLSearchParams(await c.req.text());
	const auth = await authenticateClientRequest(
		form,
		c.req.header("authorization"),
	);
	if (!auth.ok) {
		return c.json(
			{ error: "unauthorized_client", error_description: auth.error },
			401,
			noStore(),
		);
	}
	const client = auth.client;
	const grantType = form.get("grant_type");

	if (!grantType || !client.grant_types.includes(grantType)) {
		return c.json(
			{
				error: "unsupported_grant_type",
				error_description: `Unsupported grant type (supported grant types are ${client.grant_types})`,
			},
			400,
			noStore(),
		);
	}

	if (grantType === "authorization_code") {
		const code = form.get("code");
		const codeVerifier = form.get("code_verifier");
		const tokenRedirectUri = form.get("redirect_uri");
		if (!code || !codeVerifier) {
			return c.json(
				{
					error: "invalid_request",
					error_description: "code and code_verifier are required",
				},
				400,
				noStore(),
			);
		}

		const authCode = await loadAuthorizationCode(code);
		if (!authCode || authCode.clientId !== client.client_id) {
			return c.json(
				{
					error: "invalid_grant",
					error_description: "authorization code does not exist",
				},
				400,
				noStore(),
			);
		}
		if (authCode.expiresAt < Date.now() / 1000) {
			return c.json(
				{
					error: "invalid_grant",
					error_description: "authorization code has expired",
				},
				400,
				noStore(),
			);
		}

		const expectedRedirect = authCode.redirectUriProvidedExplicitly
			? authCode.redirectUri
			: null;
		if ((tokenRedirectUri ?? null) !== expectedRedirect) {
			return c.json(
				{
					error: "invalid_request",
					error_description:
						"redirect_uri did not match the one used when creating auth code",
				},
				400,
				noStore(),
			);
		}

		if (pkceChallengeFromVerifier(codeVerifier) !== authCode.codeChallenge) {
			return c.json(
				{
					error: "invalid_grant",
					error_description: "incorrect code_verifier",
				},
				400,
				noStore(),
			);
		}

		try {
			const tokens = await exchangeAuthorizationCode(client, authCode);
			return c.json(tokens, 200, noStore());
		} catch (err) {
			if (err instanceof TokenError) {
				return c.json(
					{ error: err.error, error_description: err.errorDescription },
					400,
					noStore(),
				);
			}
			throw err;
		}
	}

	if (grantType === "refresh_token") {
		const refreshTokenValue = form.get("refresh_token");
		if (!refreshTokenValue) {
			return c.json(
				{
					error: "invalid_request",
					error_description: "refresh_token is required",
				},
				400,
				noStore(),
			);
		}
		const refreshToken = await loadRefreshToken(refreshTokenValue);
		if (!refreshToken || refreshToken.clientId !== client.client_id) {
			return c.json(
				{
					error: "invalid_grant",
					error_description: "refresh token does not exist",
				},
				400,
				noStore(),
			);
		}
		if (refreshToken.expiresAt && refreshToken.expiresAt < Date.now() / 1000) {
			return c.json(
				{
					error: "invalid_grant",
					error_description: "refresh token has expired",
				},
				400,
				noStore(),
			);
		}

		const scopeParam = form.get("scope");
		const scopes = scopeParam
			? scopeParam.split(" ").filter(Boolean)
			: refreshToken.scopes;
		for (const scope of scopes) {
			if (!refreshToken.scopes.includes(scope)) {
				return c.json(
					{
						error: "invalid_scope",
						error_description: `cannot request scope \`${scope}\` not provided by refresh token`,
					},
					400,
					noStore(),
				);
			}
		}

		try {
			const tokens = await exchangeRefreshToken(client, refreshToken, scopes);
			return c.json(tokens, 200, noStore());
		} catch (err) {
			if (err instanceof TokenError) {
				return c.json(
					{ error: err.error, error_description: err.errorDescription },
					400,
					noStore(),
				);
			}
			throw err;
		}
	}

	return c.json({ error: "unsupported_grant_type" }, 400, noStore());
});

// ── /register (RFC 7591 Dynamic Client Registration) ───────────────────────

mcpOauthRouter.post("/register", async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return c.json(
			{
				error: "invalid_client_metadata",
				error_description: "Invalid JSON body",
			},
			400,
		);
	}

	const redirectUris = body.redirect_uris;
	if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
		return c.json(
			{
				error: "invalid_client_metadata",
				error_description: "redirect_uris is required",
			},
			400,
		);
	}

	let tokenEndpointAuthMethod =
		(body.token_endpoint_auth_method as string | undefined) ?? null;
	if (!tokenEndpointAuthMethod) tokenEndpointAuthMethod = "client_secret_post";

	const grantTypes = (body.grant_types as string[] | undefined) ?? [
		"authorization_code",
		"refresh_token",
	];
	const responseTypes = (body.response_types as string[] | undefined) ?? [
		"code",
	];

	let scope = (body.scope as string | undefined) ?? null;
	if (scope === null) {
		scope = DEFAULT_SCOPES.join(" ");
	} else {
		const requested = new Set(scope.split(" ").filter(Boolean));
		const valid = new Set(VALID_SCOPES);
		const invalid = [...requested].filter((s) => !valid.has(s));
		if (invalid.length > 0) {
			return c.json(
				{
					error: "invalid_client_metadata",
					error_description: `Requested scopes are not valid: ${invalid.join(", ")}`,
				},
				400,
			);
		}
	}

	if (
		!["authorization_code", "refresh_token"].every((g) =>
			grantTypes.includes(g),
		)
	) {
		return c.json(
			{
				error: "invalid_client_metadata",
				error_description:
					"grant_types must be authorization_code and refresh_token",
			},
			400,
		);
	}
	if (!responseTypes.includes("code")) {
		return c.json(
			{
				error: "invalid_client_metadata",
				error_description:
					"response_types must include 'code' for authorization_code grant",
			},
			400,
		);
	}

	const clientId = randomUUID();
	const clientIdIssuedAt = Math.floor(Date.now() / 1000);
	const clientSecret =
		tokenEndpointAuthMethod !== "none" ? randomToken(32) : null;
	const clientSecretExpiresAt =
		CLIENT_SECRET_EXPIRY_SECONDS !== null
			? clientIdIssuedAt + CLIENT_SECRET_EXPIRY_SECONDS
			: null;

	const clientInfo: OAuthClientInfo = {
		client_id: clientId,
		client_secret: clientSecret,
		client_id_issued_at: clientIdIssuedAt,
		client_secret_expires_at: clientSecretExpiresAt,
		redirect_uris: redirectUris as string[],
		token_endpoint_auth_method: tokenEndpointAuthMethod,
		grant_types: grantTypes,
		response_types: responseTypes,
		scope,
		client_name: (body.client_name as string | undefined) ?? null,
	};

	try {
		await registerClient(clientInfo);
	} catch (err) {
		if (err instanceof RegistrationError) {
			return c.json(
				{ error: err.error, error_description: err.errorDescription },
				400,
			);
		}
		throw err;
	}

	return c.json(clientInfo, 201);
});

// ── /revoke (RFC 7009) ───────────────────────────────────────────────────

mcpOauthRouter.post("/revoke", async (c) => {
	const form = new URLSearchParams(await c.req.text());
	const auth = await authenticateClientRequest(
		form,
		c.req.header("authorization"),
	);
	if (!auth.ok) {
		return c.json(
			{ error: "unauthorized_client", error_description: auth.error },
			401,
			noStore(),
		);
	}
	const client = auth.client;
	const token = form.get("token");
	if (!token) {
		return c.json(
			{ error: "invalid_request", error_description: "token is required" },
			400,
			noStore(),
		);
	}

	const hint = form.get("token_type_hint");
	const loaders: Array<
		() => Promise<{ kind: "access" | "refresh"; clientId: string } | null>
	> = [
		async () => {
			const at = await loadAccessToken(token);
			return at ? { kind: "access" as const, clientId: at.clientId } : null;
		},
		async () => {
			const rt = await loadRefreshToken(token);
			return rt ? { kind: "refresh" as const, clientId: rt.clientId } : null;
		},
	];
	const ordered = hint === "refresh_token" ? [...loaders].reverse() : loaders;

	for (const loader of ordered) {
		const found = await loader();
		if (found) {
			if (found.clientId === client.client_id) {
				if (found.kind === "access") {
					const at = await loadAccessToken(token);
					if (at) await revokeToken({ kind: "access", value: at });
				} else {
					const rt = await loadRefreshToken(token);
					if (rt) await revokeToken({ kind: "refresh", value: rt });
				}
			}
			break;
		}
	}

	return c.body(null, 200, noStore());
});
