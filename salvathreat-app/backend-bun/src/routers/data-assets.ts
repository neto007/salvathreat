/**
 * Bun-only addition (not a port). CRUD for the central data-asset catalog —
 * see the `data_assets` model comment in `prisma/schema.prisma`. A flat,
 * globally-shared catalog (like the KB threats/mitigations lists), not
 * scoped to a single product/diagram.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { isSuperuser } from "../auth/is-superuser";
import { requireStandardOrAdmin } from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	DataAssetCreateSchema,
	DataAssetUpdateSchema,
	serializeDataAsset,
} from "../schemas/data-asset";
import { parseIntPathParam, parseIntQueryParam } from "../utils/fastapi-params";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const dataAssetsRouter = new Hono<AppEnv>();
dataAssetsRouter.use("*", requireAuth);

dataAssetsRouter.get("/", async (c) => {
	const search = c.req.query("search")?.trim();
	const skip = parseIntQueryParam("skip", c.req.query("skip"), { default: 0 });
	const limit = parseIntQueryParam("limit", c.req.query("limit"), {
		default: 200,
	});

	const where = search
		? { name: { contains: search, mode: "insensitive" as const } }
		: {};

	const rows = await prisma.data_assets.findMany({
		where,
		orderBy: { name: "asc" },
		skip,
		take: limit,
	});
	return c.json(rows.map(serializeDataAsset));
});

dataAssetsRouter.get("/:id", async (c) => {
	const id = parseIntPathParam("id", c.req.param("id"));
	const row = await prisma.data_assets.findUnique({ where: { id } });
	if (!row) throw new HttpError(404, `Data asset with id ${id} not found`);
	return c.json(serializeDataAsset(row));
});

dataAssetsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, DataAssetCreateSchema);

	const row = await prisma.data_assets.create({
		data: { ...body, created_by: user.id },
	});
	return c.json(serializeDataAsset(row), 201);
});

dataAssetsRouter.put("/:id", async (c) => {
	const id = parseIntPathParam("id", c.req.param("id"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const { data: body, raw } = await parseJsonBodyWithRaw(
		c,
		DataAssetUpdateSchema,
	);

	const existing = await prisma.data_assets.findUnique({ where: { id } });
	if (!existing) throw new HttpError(404, `Data asset with id ${id} not found`);
	if (existing.created_by !== user.id && !(await isSuperuser(user.id))) {
		throw new HttpError(403, "You can only edit data assets you created");
	}

	const rawKeys =
		raw && typeof raw === "object" ? Object.keys(raw as object) : [];
	const updateData: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key in body) updateData[key] = (body as Record<string, unknown>)[key];
	}

	const updated = await prisma.data_assets.update({
		where: { id },
		data: updateData,
	});
	return c.json(serializeDataAsset(updated));
});

dataAssetsRouter.delete("/:id", async (c) => {
	const id = parseIntPathParam("id", c.req.param("id"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.data_assets.findUnique({ where: { id } });
	if (!existing) throw new HttpError(404, `Data asset with id ${id} not found`);
	if (existing.created_by !== user.id && !(await isSuperuser(user.id))) {
		throw new HttpError(403, "You can only delete data assets you created");
	}

	await prisma.data_assets.delete({ where: { id } });
	return c.body(null, 204);
});
