/** Port of `backend/app/routers/audit.py` — read-only audit log endpoints. */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import {
	canAccessProduct,
	PermissionDenied,
	requireAdmin,
} from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import { serializeAuditEvent } from "../schemas/audit";

export const auditRouter = new Hono<AppEnv>();
auditRouter.use("*", requireAuth);

/** Return audit events for a product ordered newest-first. */
auditRouter.get("/products/:productId", async (c) => {
	const user = getCurrentUser(c);
	const productId = Number(c.req.param("productId"));
	const limit = Number(c.req.query("limit") ?? "50");
	const offset = Number(c.req.query("offset") ?? "0");

	const product = await prisma.products.findUnique({
		where: { id: productId },
		include: { product_collaborators: true },
	});
	if (!product) {
		throw new HttpError(404, "Product not found");
	}
	if (!canAccessProduct(user, product)) {
		throw new PermissionDenied("Not authorized to access this product");
	}

	const rows = await prisma.audit_events.findMany({
		where: { product_id: productId },
		orderBy: { created_at: "desc" },
		skip: offset,
		take: limit,
	});

	// Collect unique user ids to resolve display names in one query.
	const userIds = [
		...new Set(
			rows.map((r) => r.user_id).filter((id): id is number => id !== null),
		),
	];
	const usersById = new Map<number, { username: string; email: string }>();
	if (userIds.length > 0) {
		const users = await prisma.users.findMany({
			where: { id: { in: userIds } },
		});
		for (const u of users) usersById.set(u.id, u);
	}

	const result = rows.map((row) => {
		const user2 = row.user_id ? usersById.get(row.user_id) : undefined;
		return serializeAuditEvent(
			row,
			user2 ? user2.username : null,
			user2 ? user2.email : null,
		);
	});
	return c.json(result);
});

/** Admin-only: return all audit events across every product, newest-first. */
auditRouter.get("/global", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const limit = Number(c.req.query("limit") ?? "100");
	const offset = Number(c.req.query("offset") ?? "0");

	const rows = await prisma.audit_events.findMany({
		orderBy: { created_at: "desc" },
		skip: offset,
		take: limit,
	});

	const userIds = [
		...new Set(
			rows.map((r) => r.user_id).filter((id): id is number => id !== null),
		),
	];
	const usersById = new Map<number, { username: string; email: string }>();
	if (userIds.length > 0) {
		const users = await prisma.users.findMany({
			where: { id: { in: userIds } },
		});
		for (const u of users) usersById.set(u.id, u);
	}

	// Resolve product names for context.
	const productIds = [
		...new Set(
			rows.map((r) => r.product_id).filter((id): id is number => id !== null),
		),
	];
	const productNamesById = new Map<number, string>();
	if (productIds.length > 0) {
		const products = await prisma.products.findMany({
			where: { id: { in: productIds } },
		});
		for (const p of products) productNamesById.set(p.id, p.name);
	}

	const result = rows.map((row) => {
		const user2 = row.user_id ? usersById.get(row.user_id) : undefined;
		const details = row.details
			? { ...(row.details as Record<string, unknown>) }
			: {};
		if (row.product_id && productNamesById.has(row.product_id)) {
			details.product_name = productNamesById.get(row.product_id);
		}
		const hasDetails = Object.keys(details).length > 0;
		return serializeAuditEvent(
			row,
			user2 ? user2.username : null,
			user2 ? user2.email : null,
			hasDetails ? details : null,
		);
	});
	return c.json(result);
});
