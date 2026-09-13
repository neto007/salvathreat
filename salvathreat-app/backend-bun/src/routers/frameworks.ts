/**
 * Port of `backend/app/routers/frameworks.py`.
 *
 * Ownership-bypass checks used to gate on `is_superuser`, a legacy boolean
 * never kept in sync with `role`/`effective_role` (see
 * docs/bun-migration-findings.md #16) — unlike `require_standard_or_admin`
 * (the write-access gate), which correctly used `effective_role` even before
 * this fix. The Python source that quirk was ported from has since been
 * fully retired, so this now uses `effectiveRole === "admin"` consistently,
 * same as every other admin bypass in this file.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { requireStandardOrAdmin } from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	FrameworkCreateSchema,
	FrameworkUpdateSchema,
	serializeFramework,
} from "../schemas/framework";
import { parseIntPathParam, parseIntQueryParam } from "../utils/fastapi-params";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const frameworksRouter = new Hono<AppEnv>();
frameworksRouter.use("*", requireAuth);

frameworksRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const skip = parseIntQueryParam("skip", c.req.query("skip"), { default: 0 });
	const limit = parseIntQueryParam("limit", c.req.query("limit"), {
		default: 100,
	});

	// Show frameworks that are NOT custom OR belong to the current user.
	const frameworks = await prisma.frameworks.findMany({
		where: { OR: [{ is_custom: false }, { user_id: user.id }] },
		skip,
		take: limit,
	});
	return c.json(frameworks.map(serializeFramework));
});

frameworksRouter.get("/:frameworkId", async (c) => {
	const frameworkId = parseIntPathParam(
		"framework_id",
		c.req.param("frameworkId"),
	);
	const user = getCurrentUser(c);

	const framework = await prisma.frameworks.findUnique({
		where: { id: frameworkId },
	});
	if (!framework) {
		throw new HttpError(404, `Framework with id ${frameworkId} not found`);
	}

	// Check access: global or current user's.
	if (
		framework.is_custom &&
		framework.user_id !== user.id &&
		user.effectiveRole !== "admin"
	) {
		throw new HttpError(403, "You do not have access to this custom framework");
	}

	return c.json(serializeFramework(framework));
});

frameworksRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, FrameworkCreateSchema);

	// Check if framework with same name exists (scoped to global + user).
	const existing = await prisma.frameworks.findFirst({
		where: {
			name: body.name,
			OR: [{ is_custom: false }, { user_id: user.id }],
		},
	});
	if (existing) {
		throw new HttpError(
			400,
			`Framework with name '${body.name}' already exists`,
		);
	}

	// `model_dump(exclude={"is_custom", "user_id"})`: both are always forced
	// server-side on create, regardless of what the client sent for them.
	const { is_custom: _isCustom, user_id: _userId, ...rest } = body;
	const framework = await prisma.frameworks.create({
		data: { ...rest, is_custom: true, user_id: user.id },
	});
	return c.json(serializeFramework(framework), 201);
});

frameworksRouter.put("/:frameworkId", async (c) => {
	const frameworkId = parseIntPathParam(
		"framework_id",
		c.req.param("frameworkId"),
	);
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const { data: body, raw } = await parseJsonBodyWithRaw(
		c,
		FrameworkUpdateSchema,
	);

	const existing = await prisma.frameworks.findUnique({
		where: { id: frameworkId },
	});
	if (!existing) {
		throw new HttpError(404, `Framework with id ${frameworkId} not found`);
	}

	const superuser = user.effectiveRole === "admin";

	// Check ownership.
	if (existing.is_custom && existing.user_id !== user.id && !superuser) {
		throw new HttpError(403, "You can only update your own custom frameworks");
	}
	if (!existing.is_custom && !superuser) {
		throw new HttpError(403, "Only admins can update standard frameworks");
	}

	// `exclude_unset` equivalent: only fields present in the raw JSON body are applied.
	const rawKeys =
		raw && typeof raw === "object" ? Object.keys(raw as object) : [];
	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key in body) data[key] = (body as Record<string, unknown>)[key];
	}

	const updated = await prisma.frameworks.update({
		where: { id: frameworkId },
		data,
	});
	return c.json(serializeFramework(updated));
});

frameworksRouter.delete("/:frameworkId", async (c) => {
	const frameworkId = parseIntPathParam(
		"framework_id",
		c.req.param("frameworkId"),
	);
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.frameworks.findUnique({
		where: { id: frameworkId },
	});
	if (!existing) {
		throw new HttpError(404, `Framework with id ${frameworkId} not found`);
	}

	const superuser = user.effectiveRole === "admin";

	// Check ownership.
	if (existing.is_custom && existing.user_id !== user.id && !superuser) {
		throw new HttpError(403, "You can only delete your own custom frameworks");
	}
	if (!existing.is_custom && !superuser) {
		throw new HttpError(403, "Only admins can delete standard frameworks");
	}

	/**
	 * The Python router only explicitly deletes `models` referencing this
	 * framework (its `framework_id` FK is NOT NULL with no DB cascade) before
	 * deleting the framework itself. But `models.Framework.threats` and
	 * `.mitigations` are declared with `cascade="all, delete-orphan"`
	 * (`backend/app/models/framework.py:22-23`), and `Threat.diagram_threats`
	 * / `Mitigation.diagram_mitigations` likewise cascade
	 * (`backend/app/models/threat.py:29`, `mitigation.py:28`) — so SQLAlchemy's
	 * ORM, invisibly to the router code, also deletes every threat and
	 * mitigation belonging to this framework, and every diagram_threat /
	 * diagram_mitigation that referenced them, all in the same `db.delete()` +
	 * `db.commit()`. None of that is expressed as a DB-level `ON DELETE
	 * CASCADE` (confirmed in schema.prisma: `threats.framework_id` and
	 * `mitigations.framework_id` are `onDelete: NoAction`), so it has to be
	 * replicated by hand here to avoid an FK-violation 500 where Python
	 * returns 204. Logged in docs/bun-migration-findings.md.
	 */
	await prisma.$transaction(async (tx) => {
		const threats = await tx.threats.findMany({
			where: { framework_id: frameworkId },
			select: { id: true },
		});
		const threatIds = threats.map((t) => t.id);
		const mitigations = await tx.mitigations.findMany({
			where: { framework_id: frameworkId },
			select: { id: true },
		});
		const mitigationIds = mitigations.map((m) => m.id);

		const diagramThreats = threatIds.length
			? await tx.diagram_threats.findMany({
					where: { threat_id: { in: threatIds } },
					select: { id: true },
				})
			: [];
		const diagramThreatIds = diagramThreats.map((dt) => dt.id);

		if (diagramThreatIds.length || mitigationIds.length) {
			await tx.diagram_mitigations.deleteMany({
				where: {
					OR: [
						{ threat_id: { in: diagramThreatIds } },
						{ mitigation_id: { in: mitigationIds } },
					],
				},
			});
		}
		if (diagramThreatIds.length) {
			await tx.diagram_threats.deleteMany({
				where: { id: { in: diagramThreatIds } },
			});
		}

		// Delete any models referencing this framework (DB-level CASCADE takes
		// care of their own diagram_threats/diagram_mitigations rows).
		await tx.models.deleteMany({ where: { framework_id: frameworkId } });

		await tx.threats.deleteMany({ where: { framework_id: frameworkId } });
		await tx.mitigations.deleteMany({ where: { framework_id: frameworkId } });
		await tx.frameworks.delete({ where: { id: frameworkId } });
	});

	return c.body(null, 204);
});
