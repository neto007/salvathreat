/**
 * Port of `backend/app/routers/mitigations.py`.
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
	MitigationCreateSchema,
	MitigationUpdateSchema,
	serializeMitigation,
} from "../schemas/mitigation";
import { parseBoolQueryParam } from "../schemas/threat";
import { parseIntPathParam, parseIntQueryParam } from "../utils/fastapi-params";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const mitigationsRouter = new Hono<AppEnv>();
mitigationsRouter.use("*", requireAuth);

mitigationsRouter.get("/", async (c) => {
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

	// Show mitigations that are NOT custom OR belong to the current user.
	const where: Record<string, unknown> = {
		OR: [{ is_custom: false }, { user_id: user.id }],
	};
	if (frameworkId !== undefined) where.framework_id = frameworkId;
	if (isCustom !== undefined) where.is_custom = isCustom;

	const mitigations = await prisma.mitigations.findMany({
		where,
		skip,
		take: limit,
	});
	return c.json(
		mitigations.map((mitigation) =>
			serializeMitigation(mitigation, user.locale),
		),
	);
});

mitigationsRouter.get("/:mitigationId", async (c) => {
	const mitigationId = parseIntPathParam(
		"mitigation_id",
		c.req.param("mitigationId"),
	);
	const user = getCurrentUser(c);

	const mitigation = await prisma.mitigations.findUnique({
		where: { id: mitigationId },
	});
	if (!mitigation) {
		throw new HttpError(404, `Mitigation with id ${mitigationId} not found`);
	}

	if (
		mitigation.is_custom &&
		mitigation.user_id !== user.id &&
		user.effectiveRole !== "admin"
	) {
		throw new HttpError(
			403,
			"You do not have access to this custom mitigation",
		);
	}

	return c.json(serializeMitigation(mitigation, user.locale));
});

mitigationsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, MitigationCreateSchema);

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
		throw new HttpError(403, "You cannot add mitigations to this framework");
	}

	// `model_dump(exclude={"user_id"})`: `user_id` is always forced server-side;
	// `is_custom` (default true) is NOT excluded — the client can override it.
	const { user_id: _userId, ...rest } = body;
	const mitigation = await prisma.mitigations.create({
		data: { ...rest, user_id: user.id },
	});
	return c.json(serializeMitigation(mitigation, user.locale), 201);
});

mitigationsRouter.put("/:mitigationId", async (c) => {
	const mitigationId = parseIntPathParam(
		"mitigation_id",
		c.req.param("mitigationId"),
	);
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const { data: body, raw } = await parseJsonBodyWithRaw(
		c,
		MitigationUpdateSchema,
	);

	const existing = await prisma.mitigations.findUnique({
		where: { id: mitigationId },
	});
	if (!existing) {
		throw new HttpError(404, `Mitigation with id ${mitigationId} not found`);
	}

	const superuser = user.effectiveRole === "admin";

	// Check ownership: custom mitigations only editable by owner or superuser.
	if (existing.is_custom && existing.user_id !== user.id && !superuser) {
		throw new HttpError(403, "You can only update your own custom mitigations");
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
			throw new HttpError(403, "You cannot move mitigations to this framework");
		}
	}

	// Snapshot originals on first edit of a predefined mitigation.
	const snapshotData: Record<string, unknown> = {};
	if (!existing.is_custom && !existing.is_modified) {
		snapshotData.original_name = existing.name;
		snapshotData.original_description = existing.description;
		snapshotData.original_category = existing.category;
		// Bun-only addition (catalog i18n): snapshot the pt-BR translation
		// alongside the English original — see the identical note in threats.ts.
		snapshotData.original_name_pt = existing.name_pt;
		snapshotData.original_description_pt = existing.description_pt;
		snapshotData.is_modified = true;
	}

	// Bun-only addition (catalog i18n): editing name/description invalidates
	// the stored Portuguese translation — see the identical note in threats.ts.
	if ("name" in updateData || "description" in updateData) {
		snapshotData.name_pt = null;
		snapshotData.description_pt = null;
	}

	const updated = await prisma.mitigations.update({
		where: { id: mitigationId },
		data: { ...snapshotData, ...updateData },
	});
	return c.json(serializeMitigation(updated, user.locale));
});

mitigationsRouter.post("/:mitigationId/revert", async (c) => {
	const mitigationId = parseIntPathParam(
		"mitigation_id",
		c.req.param("mitigationId"),
	);
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.mitigations.findUnique({
		where: { id: mitigationId },
	});
	if (!existing) {
		throw new HttpError(404, `Mitigation with id ${mitigationId} not found`);
	}
	if (existing.is_custom) {
		throw new HttpError(400, "Only predefined mitigations can be reverted");
	}
	if (!existing.is_modified) {
		throw new HttpError(400, "Mitigation has not been modified");
	}
	if (existing.original_name === null) {
		throw new HttpError(
			400,
			"Cannot revert: original name snapshot is missing",
		);
	}

	const reverted = await prisma.mitigations.update({
		where: { id: mitigationId },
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
	return c.json(serializeMitigation(reverted, user.locale));
});

mitigationsRouter.delete("/:mitigationId", async (c) => {
	const mitigationId = parseIntPathParam(
		"mitigation_id",
		c.req.param("mitigationId"),
	);
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.mitigations.findUnique({
		where: { id: mitigationId },
	});
	if (!existing) {
		throw new HttpError(404, `Mitigation with id ${mitigationId} not found`);
	}

	const superuser = user.effectiveRole === "admin";

	if (existing.is_custom && existing.user_id !== user.id && !superuser) {
		throw new HttpError(403, "You can only delete your own custom mitigations");
	}
	if (!existing.is_custom && !superuser) {
		throw new HttpError(403, "Only admins can delete standard mitigations");
	}

	/**
	 * `Mitigation.diagram_mitigations` has `cascade="all, delete-orphan"`
	 * (`backend/app/models/mitigation.py:28`) — replicated by hand since the
	 * `diagram_mitigations.mitigation_id` FK is `onDelete: NoAction`.
	 */
	await prisma.$transaction(async (tx) => {
		await tx.diagram_mitigations.deleteMany({
			where: { mitigation_id: mitigationId },
		});
		await tx.mitigations.delete({ where: { id: mitigationId } });
	});

	return c.body(null, 204);
});
