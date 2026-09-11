/**
 * Port of `backend/app/routers/products.py`.
 *
 * Kept a documented quirk from the Python source rather than "fixing" it
 * during the port (docs/bun-migration-plan.md §4 rule 6): `list_products`
 * and `delete_product` gate the admin bypass on `current_user.role`, not
 * `effective_role` — unlike `can_access_product`/`can_edit_product`, which
 * do use `effective_role`. A user who is only admin via a group role would
 * therefore NOT see every product here, nor delete another user's product,
 * even though they could edit it. Logged as a finding in
 * docs/bun-migration-findings.md; fix (if wanted) goes in both backends in
 * a separate PR, not silently here.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import {
	canAccessProduct,
	canEditProduct,
	PermissionDenied,
	requireStandardOrAdmin,
} from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	ProductCreateSchema,
	ProductUpdateSchema,
	serializeProduct,
} from "../schemas/product";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const productsRouter = new Hono<AppEnv>();
productsRouter.use("*", requireAuth);

const withCollaborators = { include: { product_collaborators: true } } as const;

function productResponse(
	product: Parameters<typeof serializeProduct>[0] & {
		user_id: number;
		product_collaborators: { user_id: number; role: string }[];
	},
	user: ReturnType<typeof getCurrentUser>,
) {
	return serializeProduct(product, canEditProduct(user, product));
}

productsRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const skip = Number(c.req.query("skip") ?? "0");
	const limit = Number(c.req.query("limit") ?? "100");

	// NOTE: `role`, not `effectiveRole` — see file-level comment.
	const where =
		user.role === "admin"
			? {}
			: {
					OR: [
						{ user_id: user.id },
						{ product_collaborators: { some: { user_id: user.id } } },
						{ is_public: true },
					],
				};

	const products = await prisma.products.findMany({
		where,
		skip,
		take: limit,
		include: { product_collaborators: true },
	});
	return c.json(products.map((p) => productResponse(p, user)));
});

productsRouter.get("/:productId", async (c) => {
	const productId = Number(c.req.param("productId"));
	const user = getCurrentUser(c);

	const product = await prisma.products.findUnique({
		where: { id: productId },
		...withCollaborators,
	});
	if (!product) {
		throw new HttpError(404, `Product with id ${productId} not found`);
	}
	if (!canAccessProduct(user, product)) {
		throw new PermissionDenied("Not authorized to access this product");
	}
	return c.json(productResponse(product, user));
});

productsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, ProductCreateSchema);

	const product = await prisma.products.create({
		data: { ...body, user_id: user.id },
	});
	return c.json(
		productResponse({ ...product, product_collaborators: [] }, user),
		201,
	);
});

productsRouter.put("/:productId", async (c) => {
	const productId = Number(c.req.param("productId"));
	const user = getCurrentUser(c);
	const { data: body, raw } = await parseJsonBodyWithRaw(
		c,
		ProductUpdateSchema,
	);

	const existing = await prisma.products.findUnique({
		where: { id: productId },
		...withCollaborators,
	});
	if (!existing) {
		throw new HttpError(404, `Product with id ${productId} not found`);
	}
	if (!canEditProduct(user, existing)) {
		throw new PermissionDenied("Not authorized to edit this product");
	}

	// `exclude_unset` equivalent: only fields present in the raw JSON body are applied.
	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];
	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key in body) data[key] = (body as Record<string, unknown>)[key];
	}

	const updated = await prisma.products.update({
		where: { id: productId },
		data,
	});
	return c.json(
		productResponse(
			{ ...updated, product_collaborators: existing.product_collaborators },
			user,
		),
	);
});

productsRouter.delete("/:productId", async (c) => {
	const productId = Number(c.req.param("productId"));
	const user = getCurrentUser(c);

	const existing = await prisma.products.findUnique({
		where: { id: productId },
	});
	if (!existing) {
		throw new HttpError(404, `Product with id ${productId} not found`);
	}
	// NOTE: `role`, not `effectiveRole` — see file-level comment.
	if (user.role !== "admin" && existing.user_id !== user.id) {
		throw new PermissionDenied("Only product owner can delete products");
	}

	await prisma.products.delete({ where: { id: productId } });
	return c.body(null, 204);
});
