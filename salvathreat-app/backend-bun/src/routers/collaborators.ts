/**
 * Port of `backend/app/routers/collaborators.py` (mounted under `/products`
 * in the Python app — `router = APIRouter(prefix="/products", ...)`, so
 * routes here are relative to a product id, matching `products.ts`'s own
 * `:productId` param name for easy side-by-side mounting).
 *
 * Two quirks preserved as-is from the Python source (docs/bun-migration-plan.md
 * §4 rule 6 — bugs/inconsistencies are ported, not fixed, and logged in
 * docs/bun-migration-findings.md):
 *
 *  1. `can_manage_collaborators` (used by add/update/remove collaborator) has
 *     NO admin bypass at all — not `role`, not `effective_role`. Only the
 *     product owner or a collaborator whose own row has `role == "owner"`
 *     can manage collaborators. An admin who neither owns nor collaborates
 *     on a product gets 403 trying to add/update/remove its collaborators,
 *     unlike every other product/collaborator permission check in this
 *     codebase, which all grant admins a blanket bypass.
 *  2. `list_collaborators` (`GET /{id}/collaborators`) has the same gap:
 *     access requires being the owner or a collaborator, with no role check
 *     of any kind — an admin who isn't either gets 403 there too.
 *  3. `list_product_members` (`GET /{id}/members`) *does* have an admin
 *     bypass, but — like `products.py`'s `list_products`/`delete_product`
 *     (finding #2) — it checks `current_user.role`, not `effective_role`.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	CollaboratorAddSchema,
	CollaboratorUpdateSchema,
	serializeCollaboratorWithDetails,
	serializeProductMember,
} from "../schemas/collaborator";
// `parsePydanticJsonBody` (not the plain `validate.ts` helper) so an invalid
// collaborator `role` gets FastAPI's exact `literal_error` 422 shape — see
// its doc comment in schemas/user.ts.
import { parsePydanticJsonBody } from "../schemas/user";
import { notifyInvitation } from "../services/notifications";

export const collaboratorsRouter = new Hono<AppEnv>();
collaboratorsRouter.use("*", requireAuth);

interface ProductWithCollaborators {
	id: number;
	name: string;
	user_id: number;
	product_collaborators: { user_id: number; role: string }[];
}

/** Port of `collaborators.py::can_manage_collaborators` — see file-level comment (quirk 1). */
function canManageCollaborators(
	user: { id: number },
	product: ProductWithCollaborators,
): boolean {
	if (product.user_id === user.id) return true;
	for (const collab of product.product_collaborators) {
		if (collab.user_id === user.id && collab.role === "owner") return true;
	}
	return false;
}

const withCollaborators = { include: { product_collaborators: true } } as const;

const collaboratorDetailsInclude = {
	include: {
		users_product_collaborators_user_idTousers: true,
		users_product_collaborators_added_byTousers: true,
	},
} as const;

function collaboratorRow(collab: {
	id: number;
	product_id: number;
	user_id: number;
	role: string;
	added_by: number;
	added_at: Date;
	users_product_collaborators_user_idTousers: {
		email: string;
		username: string;
		full_name: string | null;
	};
	users_product_collaborators_added_byTousers: { username: string };
}) {
	return serializeCollaboratorWithDetails({
		id: collab.id,
		product_id: collab.product_id,
		user_id: collab.user_id,
		role: collab.role,
		added_by: collab.added_by,
		added_at: collab.added_at,
		user_email: collab.users_product_collaborators_user_idTousers.email,
		user_username: collab.users_product_collaborators_user_idTousers.username,
		user_full_name: collab.users_product_collaborators_user_idTousers.full_name,
		added_by_username:
			collab.users_product_collaborators_added_byTousers.username,
	});
}

collaboratorsRouter.get("/:productId/members", async (c) => {
	const productId = Number(c.req.param("productId"));
	const user = getCurrentUser(c);

	const product = await prisma.products.findUnique({
		where: { id: productId },
		...withCollaborators,
	});
	if (!product) {
		throw new HttpError(404, "Product not found");
	}

	// NOTE: `role`, not `effectiveRole` — see file-level comment (quirk 3).
	const hasAccess =
		user.role === "admin" ||
		product.user_id === user.id ||
		product.product_collaborators.some(
			(cCollab) => cCollab.user_id === user.id,
		);
	if (!hasAccess) {
		throw new HttpError(403, "Not authorized to view product members");
	}

	const userIds = new Set<number>([product.user_id]);
	for (const collab of product.product_collaborators)
		userIds.add(collab.user_id);

	// NOTE: `role`, not `effectiveRole` — see file-level comment (quirk 3).
	const adminUsers = await prisma.users.findMany({ where: { role: "admin" } });
	for (const admin of adminUsers) userIds.add(admin.id);

	const users = await prisma.users.findMany({
		where: { id: { in: [...userIds] } },
	});
	return c.json(
		users.map((u) =>
			serializeProductMember({
				id: u.id,
				email: u.email,
				full_name: u.full_name,
				username: u.username,
			}),
		),
	);
});

collaboratorsRouter.get("/:productId/collaborators", async (c) => {
	const productId = Number(c.req.param("productId"));
	const user = getCurrentUser(c);

	const product = await prisma.products.findUnique({
		where: { id: productId },
		...withCollaborators,
	});
	if (!product) {
		throw new HttpError(404, "Product not found");
	}

	// NOTE: no role check at all here — see file-level comment (quirk 2).
	const hasAccess =
		product.user_id === user.id ||
		product.product_collaborators.some((collab) => collab.user_id === user.id);
	if (!hasAccess) {
		throw new HttpError(403, "Not authorized to view collaborators");
	}

	const collaborators = await prisma.product_collaborators.findMany({
		where: { product_id: productId },
		...collaboratorDetailsInclude,
	});
	return c.json(collaborators.map(collaboratorRow));
});

collaboratorsRouter.post("/:productId/collaborators", async (c) => {
	const productId = Number(c.req.param("productId"));
	const user = getCurrentUser(c);
	const { data: collaboratorData } = await parsePydanticJsonBody(
		c,
		CollaboratorAddSchema,
	);

	const product = await prisma.products.findUnique({
		where: { id: productId },
		...withCollaborators,
	});
	if (!product) {
		throw new HttpError(404, "Product not found");
	}

	// NOTE: no admin bypass at all here — see file-level comment (quirk 1).
	if (!canManageCollaborators(user, product)) {
		throw new HttpError(403, "Not authorized to manage collaborators");
	}

	const userToAdd = await prisma.users.findUnique({
		where: { id: collaboratorData.user_id },
	});
	if (!userToAdd) {
		throw new HttpError(404, "User not found");
	}

	if (collaboratorData.user_id === product.user_id) {
		throw new HttpError(400, "Cannot add product owner as collaborator");
	}

	const existing = await prisma.product_collaborators.findFirst({
		where: { product_id: productId, user_id: collaboratorData.user_id },
	});
	if (existing) {
		throw new HttpError(400, "User is already a collaborator");
	}

	const newCollaborator = await prisma.product_collaborators.create({
		data: {
			product_id: productId,
			user_id: collaboratorData.user_id,
			role: collaboratorData.role,
			added_by: user.id,
		},
		...collaboratorDetailsInclude,
	});

	// Best-effort — `notifyInvitation` never throws (see services/notifications.ts).
	await notifyInvitation(
		product.name,
		collaboratorData.user_id,
		`/products/${productId}`,
	);

	return c.json(collaboratorRow(newCollaborator), 201);
});

collaboratorsRouter.put("/:productId/collaborators/:userId", async (c) => {
	const productId = Number(c.req.param("productId"));
	const targetUserId = Number(c.req.param("userId"));
	const user = getCurrentUser(c);
	const { data: updateData } = await parsePydanticJsonBody(
		c,
		CollaboratorUpdateSchema,
	);

	const product = await prisma.products.findUnique({
		where: { id: productId },
		...withCollaborators,
	});
	if (!product) {
		throw new HttpError(404, "Product not found");
	}

	// NOTE: no admin bypass at all here — see file-level comment (quirk 1).
	if (!canManageCollaborators(user, product)) {
		throw new HttpError(403, "Not authorized to manage collaborators");
	}

	const collaborator = await prisma.product_collaborators.findFirst({
		where: { product_id: productId, user_id: targetUserId },
	});
	if (!collaborator) {
		throw new HttpError(404, "Collaborator not found");
	}

	const updated = await prisma.product_collaborators.update({
		where: { id: collaborator.id },
		data: { role: updateData.role },
		...collaboratorDetailsInclude,
	});

	return c.json(collaboratorRow(updated));
});

collaboratorsRouter.delete("/:productId/collaborators/:userId", async (c) => {
	const productId = Number(c.req.param("productId"));
	const targetUserId = Number(c.req.param("userId"));
	const user = getCurrentUser(c);

	const product = await prisma.products.findUnique({
		where: { id: productId },
		...withCollaborators,
	});
	if (!product) {
		throw new HttpError(404, "Product not found");
	}

	// NOTE: no admin bypass at all here — see file-level comment (quirk 1).
	if (!canManageCollaborators(user, product)) {
		throw new HttpError(403, "Not authorized to manage collaborators");
	}

	const collaborator = await prisma.product_collaborators.findFirst({
		where: { product_id: productId, user_id: targetUserId },
	});
	if (!collaborator) {
		throw new HttpError(404, "Collaborator not found");
	}

	await prisma.product_collaborators.delete({ where: { id: collaborator.id } });
	return c.body(null, 204);
});
