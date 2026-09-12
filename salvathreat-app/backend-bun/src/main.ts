/**
 * Port of `backend/app/main.py` — Fase 0 + Fase 1 subset.
 *
 * Only the routers ported so far are mounted (`auth`, `products` — read
 * only). Every other router in the Python app (see docs/bun-migration-plan.md
 * §1) is not wired yet; mounting them is the job of Fases 2–10.
 */
import { serve } from "bun";
import { Hono } from "hono";
import { websocket as bunWebsocket } from "hono/bun";
import { cors } from "hono/cors";
import pino from "pino";
import { settings } from "./config";
import { checkDatabaseConnection } from "./database";
import { errorHandler } from "./errors";
import type { AppEnv } from "./hono-env";
import { mcpOauthRouter } from "./mcp/oauth-router";
import { mcpOauthUiRouter } from "./mcp/oauth-ui";
import { handleMcpRequest } from "./mcp/server";
import { aiConfigRouter } from "./routers/ai-config";
import { aiConversationsRouter } from "./routers/ai-conversations";
import { analyticsRouter } from "./routers/analytics";
import { apiTokensRouter } from "./routers/api-tokens";
import { approvalsRouter } from "./routers/approvals";
import { attackRouter } from "./routers/attack";
import { auditRouter } from "./routers/audit";
import { authRouter } from "./routers/auth";
import { collaborationRouter } from "./routers/collaboration";
import { collaboratorsRouter } from "./routers/collaborators";
import { componentTemplatesRouter } from "./routers/component-templates";
import { dataAssetsRouter } from "./routers/data-assets";
import { diagramMitigationsRouter } from "./routers/diagram-mitigations";
import { diagramThreatsRouter } from "./routers/diagram-threats";
import { diagramVersionsRouter } from "./routers/diagram-versions";
import { diagramsRouter } from "./routers/diagrams";
import { frameworksRouter } from "./routers/frameworks";
import { groupsRouter } from "./routers/groups";
import { integrationsRouter } from "./routers/integrations";
import { invitationsRouter } from "./routers/invitations";
import { ldapProvidersRouter } from "./routers/ldap-providers";
import { mitigationsRouter } from "./routers/mitigations";
import { modelsRouter } from "./routers/models";
import { notificationsRouter } from "./routers/notifications";
import { oidcProvidersRouter } from "./routers/oidc-providers";
import { productDownloadsRouter } from "./routers/product-downloads";
import { productsRouter } from "./routers/products";
import { scimRouter } from "./routers/scim";
import { scimTokensRouter } from "./routers/scim-tokens";
import { searchRouter } from "./routers/search";
import { threatsRouter } from "./routers/threats";
import { usersRouter } from "./routers/users";

export const logger = pino({ level: settings.debug ? "debug" : "info" });

export const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
	c.set("logger", logger);
	await next();
});

// Configure CORS — same origins, same `expose_headers` as `app/main.py`.
app.use(
	"*",
	cors({
		origin: settings.corsOrigins,
		credentials: true,
		allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
		allowHeaders: ["*"],
		exposeHeaders: ["Content-Disposition"],
	}),
);

app.onError(errorHandler);

app.get("/health", async (c) => {
	const dbOk = await checkDatabaseConnection();
	if (!dbOk)
		return c.json({ status: "unhealthy", database: "unreachable" }, 503);
	return c.json({ status: "healthy" });
});

app.route("/api/auth", authRouter);
app.route("/api/products", productsRouter);
app.route("/api/diagrams", diagramsRouter);
app.route("/api/diagram-versions", diagramVersionsRouter);
app.route("/api/diagram-threats", diagramThreatsRouter);
app.route("/api/diagram-mitigations", diagramMitigationsRouter);
app.route("/api/groups", groupsRouter);
app.route("/api/api-tokens", apiTokensRouter);
app.route("/api/notifications", notificationsRouter);
app.route("/api/approvals", approvalsRouter);
app.route("/api/audit", auditRouter);
app.route("/api/component-templates", componentTemplatesRouter);
app.route("/api/data-assets", dataAssetsRouter);
app.route("/api/users", usersRouter);
app.route("/api/products", collaboratorsRouter);
app.route("/api/attack", attackRouter);
app.route("/api/search", searchRouter);
app.route("/api/analytics", analyticsRouter);
// SCIM 2.0 endpoints are mounted at /scim/v2 (not /api) per RFC 7644 convention — same as `backend/app/main.py`.
app.route("/scim/v2", scimRouter);
app.route("/api/frameworks", frameworksRouter);
app.route("/api/threats", threatsRouter);
app.route("/api/mitigations", mitigationsRouter);
app.route("/api/models", modelsRouter);
app.route("/api/products", productDownloadsRouter);
app.route("/api/invitations", invitationsRouter);
app.route("/api/integrations", integrationsRouter);
app.route("/api/sso/providers", oidcProvidersRouter);
app.route("/api/ldap/providers", ldapProvidersRouter);
app.route("/api/scim-tokens", scimTokensRouter);
app.route("/api/ai-config", aiConfigRouter);
app.route("/api/ai-conversations", aiConversationsRouter);
// Same as `backend/app/routers/collaboration.py` — mounted at root, not under /api.
app.route("/", collaborationRouter);

// MCP server + its OAuth 2.1 authorization server, mounted at the domain
// root like Python's `app.mount("/", mcp_asgi_app)` — RFC 8414/9728
// discovery expects the well-known documents at the root, not under a
// prefix. `/oauth/login` and `/oauth/consent` (mcpOauthUiRouter) must exist
// before a client hits `/authorize`, since that's where it redirects.
app.route("/", mcpOauthUiRouter);
app.route("/", mcpOauthRouter);
app.on(["GET", "POST", "DELETE"], "/mcp/", handleMcpRequest);

if (import.meta.main) {
	const port = Number(Bun.env.PORT ?? 8000);
	serve({
		port,
		fetch: app.fetch,
		websocket: bunWebsocket,
		// Bun's default is 10s of no bytes sent on a connection before it is
		// killed mid-response — too short for the AI chat SSE endpoint, which
		// can go quiet for a while waiting on a slow model or a multi-step
		// tool-calling loop before it has anything to stream back. Python has
		// no equivalent cap (uvicorn has none by default), so this isn't a
		// deliberate behavior difference to preserve — it's a Bun-specific
		// default that broke real usage (client saw
		// `ERR_INCOMPLETE_CHUNKED_ENCODING` mid-stream). 255s is the practical
		// max Bun accepts for this option.
		idleTimeout: 255,
	});
	logger.info(
		{ port, title: settings.apiTitle, version: settings.apiVersion },
		"backend-bun listening",
	);
}
