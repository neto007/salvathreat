/**
 * Port of `backend/app/main.py` — Fase 0 + Fase 1 subset.
 *
 * Only the routers ported so far are mounted (`auth`, `products` — read
 * only). Every other router in the Python app (see docs/bun-migration-plan.md
 * §1) is not wired yet; mounting them is the job of Fases 2–10.
 */
import { serve } from "bun";
import { Hono } from "hono";
import { cors } from "hono/cors";
import pino from "pino";
import { settings } from "./config";
import { checkDatabaseConnection } from "./database";
import { errorHandler } from "./errors";
import type { AppEnv } from "./hono-env";
import { authRouter } from "./routers/auth";
import { productsRouter } from "./routers/products";
import { diagramsRouter } from "./routers/diagrams";
import { diagramVersionsRouter } from "./routers/diagram-versions";
import { diagramThreatsRouter } from "./routers/diagram-threats";
import { diagramMitigationsRouter } from "./routers/diagram-mitigations";
import { groupsRouter } from "./routers/groups";
import { apiTokensRouter } from "./routers/api-tokens";
import { notificationsRouter } from "./routers/notifications";
import { approvalsRouter } from "./routers/approvals";
import { auditRouter } from "./routers/audit";
import { componentTemplatesRouter } from "./routers/component-templates";
import { usersRouter } from "./routers/users";
import { collaboratorsRouter } from "./routers/collaborators";
import { attackRouter } from "./routers/attack";
import { searchRouter } from "./routers/search";
import { analyticsRouter } from "./routers/analytics";
import { frameworksRouter } from "./routers/frameworks";
import { threatsRouter } from "./routers/threats";
import { mitigationsRouter } from "./routers/mitigations";
import { modelsRouter } from "./routers/models";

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
app.route("/api/users", usersRouter);
app.route("/api/products", collaboratorsRouter);
app.route("/api/attack", attackRouter);
app.route("/api/search", searchRouter);
app.route("/api/analytics", analyticsRouter);
app.route("/api/frameworks", frameworksRouter);
app.route("/api/threats", threatsRouter);
app.route("/api/mitigations", mitigationsRouter);
app.route("/api/models", modelsRouter);

if (import.meta.main) {
	const port = Number(Bun.env.PORT ?? 8000);
	serve({ port, fetch: app.fetch });
	logger.info(
		{ port, title: settings.apiTitle, version: settings.apiVersion },
		"backend-bun listening",
	);
}
