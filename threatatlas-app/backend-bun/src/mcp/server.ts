/**
 * Port of `backend/app/mcp/server.py` — builds the ThreatAtlas MCP server
 * and exposes it as a Hono route.
 *
 * Python's FastMCP is stateless (`stateless_http=True`) and shares one
 * `mcp_asgi_app` across every request. The TS SDK's `McpServer` instance is
 * mutated by `connect()` (it owns the transport, one at a time), so a
 * shared, long-lived instance would leak request state (in particular:
 * which authenticated user a tool call should act as) across concurrent
 * requests. This builds a fresh `McpServer` + stateless
 * `WebStandardStreamableHTTPServerTransport` pair per HTTP request instead
 * — cheap (registering 29 tool closures is not expensive) and gives the
 * same statelessness guarantee Python's `stateless_http=True` documents,
 * without the cross-request bleed risk of sharing one instance.
 *
 * Bearer-token verification reuses `oauth-provider.ts`'s `loadAccessToken`
 * (including the legacy `ta_`/JWT static-token fallback), exactly as
 * `ThreatAtlasOAuthProvider.load_access_token` does for Python's
 * `auth_server_provider`.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Context } from "hono";
import type { AppEnv } from "../hono-env";
import { loadAccessToken } from "./oauth-provider";
import { MCP_TOOLS } from "./tools";

function buildServerForUser(userId: number): McpServer {
	const server = new McpServer({ name: "threatatlas", version: "1.0.0" });
	for (const tool of MCP_TOOLS) {
		server.registerTool(
			tool.name,
			{ description: tool.description, inputSchema: tool.inputSchema },
			async (args) => {
				try {
					const result = await tool.execute(
						userId,
						args as Record<string, unknown>,
					);
					return {
						content: [
							{
								type: "text" as const,
								text: result === undefined ? "" : JSON.stringify(result),
							},
						],
					};
				} catch (err) {
					return {
						content: [
							{
								type: "text" as const,
								text: err instanceof Error ? err.message : String(err),
							},
						],
						isError: true,
					};
				}
			},
		);
	}
	return server;
}

function unauthorized(c: Context<AppEnv>): Response {
	const base = new URL(c.req.url).origin;
	return new Response(JSON.stringify({ error: "unauthorized" }), {
		status: 401,
		headers: {
			"Content-Type": "application/json",
			"WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
		},
	});
}

/** Hono handler for `/mcp/` (GET/POST/DELETE) — the Streamable HTTP transport endpoint. */
export async function handleMcpRequest(c: Context<AppEnv>): Promise<Response> {
	const authHeader = c.req.header("authorization");
	const match = authHeader?.match(/^Bearer (.+)$/i);
	if (!match) return unauthorized(c);

	const accessToken = await loadAccessToken(match[1] as string);
	if (!accessToken?.scopes.includes("mcp") || !accessToken.subject) {
		return unauthorized(c);
	}

	const userId = Number(accessToken.subject);
	if (!Number.isInteger(userId)) return unauthorized(c);

	const server = buildServerForUser(userId);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
	});
	await server.connect(transport);

	return transport.handleRequest(c.req.raw, {
		authInfo: {
			token: accessToken.token,
			clientId: accessToken.clientId,
			scopes: accessToken.scopes,
			expiresAt: accessToken.expiresAt ?? undefined,
			extra: { subject: accessToken.subject },
		},
	});
}
