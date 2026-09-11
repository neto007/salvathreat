/**
 * Real integration test for the MCP server (`backend/app/mcp/*.py` +
 * `backend/app/routers/mcp_oauth_ui.py`, ported to `src/mcp/*.ts`).
 *
 * Not a mock: drives the actual OAuth 2.1 + PKCE authorization-code flow
 * (dynamic client registration, `/authorize`, our real login/consent HTML
 * pages, `/token`, `/revoke`) with real HTTP requests against a real
 * `Bun.serve()` instance (the official `@modelcontextprotocol/sdk` client's
 * `StreamableHTTPClientTransport` makes real `fetch()` calls, so — same
 * reasoning as `collaboration.test.ts` for WebSocket — the in-process
 * `app.request()` pattern can't be used for the `/mcp/` leg), then connects
 * a real MCP client and calls real tools, verifying the results land in
 * Postgres through the exact same REST routers/RBAC as the web UI.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serve } from "bun";
import { websocket } from "hono/bun";
import { getPasswordHash } from "../../src/auth/password";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const PORT = 18822;
const ORIGIN = `http://localhost:${PORT}`;
let server: ReturnType<typeof serve>;

const TEST_EMAIL = "bun-test-mcp-oauth@example.com";
const TEST_PASSWORD = "Mcp-Test-Password-123!";
let userId: number;
const createdProductIds: number[] = [];

async function sha256Base64Url(input: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(input),
	);
	return Buffer.from(digest).toString("base64url");
}

function extractCookie(res: Response): string | undefined {
	return res.headers.get("set-cookie")?.split(";")[0];
}

beforeAll(async () => {
	server = serve({ port: PORT, fetch: app.fetch, websocket });

	await prisma.users.deleteMany({ where: { email: TEST_EMAIL } });
	const user = await prisma.users.create({
		data: {
			email: TEST_EMAIL,
			username: "bun-test-mcp-oauth",
			hashed_password: await getPasswordHash(TEST_PASSWORD),
			full_name: "Bun Test MCP OAuth User",
			is_active: true,
			is_superuser: false,
			role: "admin",
		},
	});
	userId = user.id;
});

afterAll(async () => {
	for (const id of createdProductIds) {
		await prisma.products.delete({ where: { id } }).catch(() => {});
	}
	await prisma.mcp_pending_authorizations.deleteMany({}).catch(() => {});
	await prisma.mcp_authorization_codes.deleteMany({}).catch(() => {});
	await prisma.mcp_access_tokens.deleteMany({}).catch(() => {});
	await prisma.mcp_refresh_tokens.deleteMany({}).catch(() => {});
	await prisma.mcp_oauth_clients.deleteMany({}).catch(() => {});
	await prisma.users.deleteMany({ where: { id: userId } }).catch(() => {});
	server.stop(true);
});

describe("MCP OAuth 2.1 discovery", () => {
	test("exposes RFC 8414 authorization-server metadata", async () => {
		const res = await fetch(`${ORIGIN}/.well-known/oauth-authorization-server`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;
		expect(body.authorization_endpoint).toBeTruthy();
		expect(body.token_endpoint).toBeTruthy();
		expect(body.registration_endpoint).toBeTruthy();
		expect(body.code_challenge_methods_supported).toEqual(["S256"]);
	});

	test("exposes RFC 9728 protected-resource metadata", async () => {
		const res = await fetch(
			`${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;
		expect(body.resource).toBeTruthy();
		expect(body.authorization_servers).toBeTruthy();
	});

	test("rejects an unauthenticated /mcp/ call with a resource_metadata challenge", async () => {
		const res = await fetch(`${ORIGIN}/mcp/`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(res.status).toBe(401);
		expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
	});
});

describe("MCP OAuth 2.1 authorization-code + PKCE flow", () => {
	test("dynamic registration, login/consent UI, token exchange, tool call, revocation — full real round trip", async () => {
		// 1) Dynamic client registration (RFC 7591).
		const regRes = await fetch(`${ORIGIN}/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				redirect_uris: ["http://127.0.0.1:9999/callback"],
				client_name: "bun-test MCP client",
			}),
		});
		expect(regRes.status).toBe(201);
		const client = (await regRes.json()) as {
			client_id: string;
			client_secret: string;
		};
		expect(client.client_id).toBeTruthy();
		expect(client.client_secret).toBeTruthy();

		// 2) Build a real PKCE pair and hit /authorize.
		const verifier = Buffer.from(
			crypto.getRandomValues(new Uint8Array(32)),
		).toString("base64url");
		const challenge = await sha256Base64Url(verifier);
		const state = "bun-test-state";
		const authorizeUrl = `${ORIGIN}/authorize?${new URLSearchParams({
			client_id: client.client_id,
			redirect_uri: "http://127.0.0.1:9999/callback",
			response_type: "code",
			code_challenge: challenge,
			code_challenge_method: "S256",
			state,
			scope: "mcp",
		})}`;
		const authRes = await fetch(authorizeUrl, { redirect: "manual" });
		expect(authRes.status).toBe(302);
		const loginUrl = authRes.headers.get("location") as string;
		expect(loginUrl).toContain("/oauth/login?req=");

		// 3) Our own login page renders, then accepts real credentials.
		const loginPageRes = await fetch(`${ORIGIN}${loginUrl}`);
		expect(loginPageRes.status).toBe(200);
		expect(await loginPageRes.text()).toContain(
			"Sign in to connect your MCP client",
		);

		const req = new URL(loginUrl, ORIGIN).searchParams.get("req") as string;
		const loginSubmitRes = await fetch(`${ORIGIN}/oauth/login`, {
			method: "POST",
			redirect: "manual",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				req,
				email: TEST_EMAIL,
				password: TEST_PASSWORD,
			}),
		});
		expect(loginSubmitRes.status).toBe(200);
		expect(await loginSubmitRes.text()).toContain("Authorize access");
		const sessionCookie = extractCookie(loginSubmitRes) as string;
		expect(sessionCookie).toBeTruthy();

		// 4) Approve consent -> real authorization code back at the client's redirect_uri.
		const consentRes = await fetch(`${ORIGIN}/oauth/consent`, {
			method: "POST",
			redirect: "manual",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				Cookie: sessionCookie,
			},
			body: new URLSearchParams({ req, action: "approve" }),
		});
		expect(consentRes.status).toBe(302);
		const callbackUrl = new URL(consentRes.headers.get("location") as string);
		expect(callbackUrl.searchParams.get("state")).toBe(state);
		const code = callbackUrl.searchParams.get("code") as string;
		expect(code).toBeTruthy();

		// 5) Exchange the code for tokens at /token with the real PKCE verifier.
		const tokenRes = await fetch(`${ORIGIN}/token`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code,
				redirect_uri: "http://127.0.0.1:9999/callback",
				client_id: client.client_id,
				client_secret: client.client_secret,
				code_verifier: verifier,
			}),
		});
		expect(tokenRes.status).toBe(200);
		const tokens = (await tokenRes.json()) as {
			access_token: string;
			refresh_token: string;
			scope: string;
		};
		expect(tokens.access_token).toBeTruthy();
		expect(tokens.scope).toBe("mcp");

		// 6) Connect a real MCP client over Streamable HTTP with the OAuth token.
		const transport = new StreamableHTTPClientTransport(
			new URL(`${ORIGIN}/mcp/`),
			{
				requestInit: {
					headers: { Authorization: `Bearer ${tokens.access_token}` },
				},
			},
		);
		const mcpClient = new Client({
			name: "bun-test-mcp-client",
			version: "1.0.0",
		});
		await mcpClient.connect(transport);

		const toolList = await mcpClient.listTools();
		expect(toolList.tools.length).toBe(29);
		expect(toolList.tools.map((t) => t.name)).toContain("create_product");

		// 7) A real tool call runs through the real REST router + RBAC + Postgres.
		const created = await mcpClient.callTool({
			name: "create_product",
			arguments: { name: "bun-test-mcp-product" },
		});
		const createdText = (
			created.content as Array<{ type: string; text: string }>
		)[0]?.text as string;
		const createdProduct = JSON.parse(createdText) as {
			id: number;
			name: string;
		};
		expect(createdProduct.name).toBe("bun-test-mcp-product");
		createdProductIds.push(createdProduct.id);

		const row = await prisma.products.findUnique({
			where: { id: createdProduct.id },
		});
		expect(row?.user_id).toBe(userId);

		const listed = await mcpClient.callTool({
			name: "list_products",
			arguments: {},
		});
		const listedText = (
			listed.content as Array<{ type: string; text: string }>
		)[0]?.text as string;
		const listedProducts = JSON.parse(listedText) as Array<{ id: number }>;
		expect(listedProducts.some((p) => p.id === createdProduct.id)).toBe(true);

		// 8) A tool error (missing resource) surfaces as a clean isError result, not a crash.
		const missing = await mcpClient.callTool({
			name: "get_product",
			arguments: { product_id: 999999999 },
		});
		expect(missing.isError).toBe(true);

		await mcpClient.close();

		// 9) Revoking the access token invalidates it immediately.
		const revokeRes = await fetch(`${ORIGIN}/revoke`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				token: tokens.access_token,
				client_id: client.client_id,
				client_secret: client.client_secret,
			}),
		});
		expect(revokeRes.status).toBe(200);

		const postRevokeRes = await fetch(`${ORIGIN}/mcp/`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokens.access_token}`,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(postRevokeRes.status).toBe(401);
	}, 20000);
});

describe("MCP legacy static-token fallback", () => {
	test("a normal JWT (not an OAuth token) still authenticates /mcp/", async () => {
		const loginRes = await app.request("/api/auth/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
		});
		const { access_token } = (await loginRes.json()) as {
			access_token: string;
		};

		const transport = new StreamableHTTPClientTransport(
			new URL(`${ORIGIN}/mcp/`),
			{
				requestInit: { headers: { Authorization: `Bearer ${access_token}` } },
			},
		);
		const mcpClient = new Client({
			name: "bun-test-legacy-client",
			version: "1.0.0",
		});
		await mcpClient.connect(transport);
		const toolList = await mcpClient.listTools();
		expect(toolList.tools.length).toBe(29);
		await mcpClient.close();
	}, 10000);
});
