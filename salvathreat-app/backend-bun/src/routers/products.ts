/**
 * Port of `backend/app/routers/products.py`.
 *
 * `list_products`/`delete_product` used to gate the admin bypass on
 * `current_user.role` instead of `effective_role`, unlike
 * `can_access_product`/`can_edit_product` in the same router — a user who
 * was only admin via a group role could edit any product but not see it in
 * this list nor delete someone else's (see docs/bun-migration-findings.md
 * #2). The Python source that quirk was ported from has since been fully
 * retired, so there's no cross-backend parity left to preserve; fixed here
 * to use `effectiveRole` consistently with the rest of this file.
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

	const where =
		user.effectiveRole === "admin"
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
	if (user.effectiveRole !== "admin" && existing.user_id !== user.id) {
		throw new PermissionDenied("Only product owner can delete products");
	}

	/**
	 * `diagrams.product_id` is `onDelete: NoAction` — deleting a product with
	 * any diagram still attached fails the FK check with a 500 instead of the
	 * expected 204 (confirmed live: `diagrams_product_id_fkey` violation).
	 * `diagram_threats.diagram_id`/`diagram_mitigations.diagram_id` are ALSO
	 * `NoAction` (confirmed live too, the hard way: deleting `diagrams` first
	 * on its own still 500s on `diagram_mitigations_diagram_id_fkey` — a
	 * NoAction FK isn't "rescued" by an unrelated Cascade path, e.g.
	 * `diagram_mitigations.model_id -> models`, finishing first), so those
	 * need deleting explicitly too, before `models` and `diagrams`
	 * themselves. Everything else below a diagram (their own versions/
	 * attack-technique rows, ai_conversations -> ai_messages,
	 * diagram_versions) does cascade for real; `product_collaborators` and
	 * `audit_events` cascade directly from the product.
	 */
	await prisma.$transaction(async (tx) => {
		const diagramIds = (
			await tx.diagrams.findMany({
				where: { product_id: productId },
				select: { id: true },
			})
		).map((d) => d.id);
		if (diagramIds.length > 0) {
			await tx.diagram_mitigations.deleteMany({
				where: { diagram_id: { in: diagramIds } },
			});
			await tx.diagram_threats.deleteMany({
				where: { diagram_id: { in: diagramIds } },
			});
			await tx.models.deleteMany({ where: { diagram_id: { in: diagramIds } } });
			await tx.diagrams.deleteMany({ where: { id: { in: diagramIds } } });
		}
		await tx.products.delete({ where: { id: productId } });
	});
	return c.body(null, 204);
});
