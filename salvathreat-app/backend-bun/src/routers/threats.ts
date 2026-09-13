/**
 * Port of `backend/app/routers/threats.py`.
 *
 * Ownership-bypass checks used to gate on `is_superuser`, a legacy boolean
 * never kept in sync with `role`/`effective_role` (see
 * docs/bun-migration-findings.md #16) — fixed to use `effectiveRole ===
 * "admin"` consistently, now that the Python source that quirk was ported
 * from has been fully retired.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { requireStandardOrAdmin } from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	parseBoolQueryParam,
	serializeThreat,
	ThreatCreateSchema,
	ThreatUpdateSchema,
} from "../schemas/threat";
import { parseIntPathParam, parseIntQueryParam } from "../utils/fastapi-params";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const threatsRouter = new Hono<AppEnv>();
threatsRouter.use("*", requireAuth);

threatsRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const frameworkIdRaw = c.req.query("framework_id");
	const frameworkId =
		frameworkIdRaw !== undefined
			? parseIntQueryParam("framework_id", frameworkIdRaw, { default: 0 })
			: undefined;
	const isCustom = parseBoolQueryParam("is_custom", c.req.query("is_custom"));
	const skip = parseIntQueryParam("skip", c.req.query("skip"), { default: 0 });
	const limit = parseIntQueryParam("limit", c.req.query("limit"), {
		default: 100,
	});

	// Show threats that are NOT custom OR belong to the current user.
	const where: Record<string, unknown> = {
		OR: [{ is_custom: false }, { user_id: user.id }],
	};
	if (frameworkId !== undefined) where.framework_id = frameworkId;
	if (isCustom !== undefined) where.is_custom = isCustom;

	const threats = await prisma.threats.findMany({ where, skip, take: limit });
	return c.json(threats.map((threat) => serializeThreat(threat, user.locale)));
});

threatsRouter.get("/:threatId", async (c) => {
	const threatId = parseIntPathParam("threat_id", c.req.param("threatId"));
	const user = getCurrentUser(c);

	const threat = await prisma.threats.findUnique({ where: { id: threatId } });
	if (!threat) {
		throw new HttpError(404, `Threat with id ${threatId} not found`);
	}

	if (
		threat.is_custom &&
		threat.user_id !== user.id &&
		user.effectiveRole !== "admin"
	) {
		throw new HttpError(403, "You do not have access to this custom threat");
	}

	return c.json(serializeThreat(threat, user.locale));
});

threatsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, ThreatCreateSchema);

	// Check if framework exists and user has access to it.
	const framework = await prisma.frameworks.findUnique({
		where: { id: body.framework_id },
	});
	if (!framework) {
		throw new HttpError(
			404,
			`Framework with id ${body.framework_id} not found`,
		);
	}
	if (
		framework.is_custom &&
		framework.user_id !== user.id &&
		user.effectiveRole !== "admin"
	) {
		throw new HttpError(403, "You cannot add threats to this framework");
	}

	// `model_dump(exclude={"user_id"})`: `user_id` is always forced server-side;
	// `is_custom` (default true) is NOT excluded — the client can override it.
	const { user_id: _userId, ...rest } = body;
	const threat = await prisma.threats.create({
		data: { ...rest, user_id: user.id },
	});
	return c.json(serializeThreat(threat, user.locale), 201);
});

threatsRouter.put("/:threatId", async (c) => {
	const threatId = parseIntPathParam("threat_id", c.req.param("threatId"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const { data: body, raw } = await parseJsonBodyWithRaw(c, ThreatUpdateSchema);

	const existing = await prisma.threats.findUnique({
		where: { id: threatId },
	});
	if (!existing) {
		throw new HttpError(404, `Threat with id ${threatId} not found`);
	}

	const superuser = user.effectiveRole === "admin";

	// Check ownership: custom threats only editable by owner or superuser.
	if (existing.is_custom && existing.user_id !== user.id && !superuser) {
		throw new HttpError(403, "You can only update your own custom threats");
	}

	const rawKeys =
		raw && typeof raw === "object" ? Object.keys(raw as object) : [];
	const updateData: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key in body) updateData[key] = (body as Record<string, unknown>)[key];
	}

	// If framework_id is being updated, verify it exists and user has access.
	if ("framework_id" in updateData) {
		const newFrameworkId = updateData.framework_id as number;
		const framework = await prisma.frameworks.findUnique({
			where: { id: newFrameworkId },
		});
		if (!framework) {
			throw new HttpError(404, `Framework with id ${newFrameworkId} not found`);
		}
		if (framework.is_custom && framework.user_id !== user.id && !superuser) {
			throw new HttpError(403, "You cannot move threats to this framework");
		}
	}

	// Snapshot originals on first edit of a predefined threat.
	const snapshotData: Record<string, unknown> = {};
	if (!existing.is_custom && !existing.is_modified) {
		snapshotData.original_name = existing.name;
		snapshotData.original_description = existing.description;
		snapshotData.original_category = existing.category;
		// Bun-only addition (catalog i18n): snapshot the pt-BR translation
		// alongside the English original so /revert can restore both
		// together — see the name_pt clearing note just below.
		snapshotData.original_name_pt = existing.name_pt;
		snapshotData.original_description_pt = existing.description_pt;
		snapshotData.is_modified = true;
	}

	// Bun-only addition (catalog i18n): editing name/description invalidates
	// the stored Portuguese translation, which would otherwise still describe
	// the pre-edit content — clear it so English (the language the edit was
	// made in) shows until someone supplies a fresh translation.
	if ("name" in updateData || "description" in updateData) {
		snapshotData.name_pt = null;
		snapshotData.description_pt = null;
	}

	const updated = await prisma.threats.update({
		where: { id: threatId },
		data: { ...snapshotData, ...updateData },
	});
	return c.json(serializeThreat(updated, user.locale));
});

threatsRouter.post("/:threatId/revert", async (c) => {
	const threatId = parseIntPathParam("threat_id", c.req.param("threatId"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.threats.findUnique({
		where: { id: threatId },
	});
	if (!existing) {
		throw new HttpError(404, `Threat with id ${threatId} not found`);
	}
	if (existing.is_custom) {
		throw new HttpError(400, "Only predefined threats can be reverted");
	}
	if (!existing.is_modified) {
		throw new HttpError(400, "Threat has not been modified");
	}
	if (existing.original_name === null) {
		throw new HttpError(
			400,
			"Cannot revert: original name snapshot is missing",
		);
	}

	const reverted = await prisma.threats.update({
		where: { id: threatId },
		data: {
			name: existing.original_name,
			description: existing.original_description,
			category: existing.original_category,
			// Bun-only addition (catalog i18n): restore the pt-BR translation
			// snapshotted at edit time, alongside the English original.
			name_pt: existing.original_name_pt,
			description_pt: existing.original_description_pt,
			is_modified: false,
			original_name: null,
			original_description: null,
			original_category: null,
			original_name_pt: null,
			original_description_pt: null,
		},
	});
	return c.json(serializeThreat(reverted, user.locale));
});

threatsRouter.delete("/:threatId", async (c) => {
	const threatId = parseIntPathParam("threat_id", c.req.param("threatId"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.threats.findUnique({
		where: { id: threatId },
	});
	if (!existing) {
		throw new HttpError(404, `Threat with id ${threatId} not found`);
	}

	const superuser = user.effectiveRole === "admin";

	if (existing.is_custom && existing.user_id !== user.id && !superuser) {
		throw new HttpError(403, "You can only delete your own custom threats");
	}
	if (!existing.is_custom && !superuser) {
		throw new HttpError(403, "Only admins can delete standard threats");
	}

	/**
	 * `Threat.diagram_threats` has `cascade="all, delete-orphan"`
	 * (`backend/app/models/threat.py:29`), and `DiagramThreat.diagram_mitigations`
	 * (linked via `threat_id`) likewise cascades (`threat.py:61-62`) — replicated
	 * by hand since the DB FKs are `onDelete: NoAction`. See the framework
	 * delete handler's comment for the same pattern.
	 */
	await prisma.$transaction(async (tx) => {
		const diagramThreats = await tx.diagram_threats.findMany({
			where: { threat_id: threatId },
			select: { id: true },
		});
		const diagramThreatIds = diagramThreats.map((dt) => dt.id);
		if (diagramThreatIds.length) {
			await tx.diagram_mitigations.deleteMany({
				where: { threat_id: { in: diagramThreatIds } },
			});
			await tx.diagram_threats.deleteMany({
				where: { id: { in: diagramThreatIds } },
			});
		}
		await tx.threats.delete({ where: { id: threatId } });
	});

	return c.body(null, 204);
});
