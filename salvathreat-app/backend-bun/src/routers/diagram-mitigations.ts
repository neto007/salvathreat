/** Port of `backend/app/routers/diagram_mitigations.py`. */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import {
	canAccessProduct,
	canEditProduct,
	PermissionDenied,
	requireStandardOrAdmin,
} from "../auth/permissions";
import type { AuthUser } from "../auth/types";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	DiagramMitigationCreateSchema,
	DiagramMitigationUpdateSchema,
	serializeDiagramMitigation,
	serializeDiagramMitigationWithDetails,
} from "../schemas/diagram-mitigation";
import { logEvent } from "../services/audit";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const diagramMitigationsRouter = new Hono<AppEnv>();
diagramMitigationsRouter.use("*", requireAuth);

const withDetails = {
	include: {
		mitigations: true,
		models: true,
		diagrams: {
			include: { products: { include: { product_collaborators: true } } },
		},
	},
} as const;

async function accessibleDiagramIdsWhere(user: AuthUser) {
	// NOTE: `role`, not `effectiveRole` — same documented quirk as products.ts (finding #2).
	if (user.role === "admin") return {};
	return {
		diagrams: {
			products: {
				OR: [
					{ user_id: user.id },
					{ product_collaborators: { some: { user_id: user.id } } },
					{ is_public: true },
				],
			},
		},
	};
}

diagramMitigationsRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const diagramId = c.req.query("diagram_id");
	const modelId = c.req.query("model_id");
	const elementId = c.req.query("element_id");
	const skip = Number(c.req.query("skip") ?? "0");
	// Same reasoning as diagram-threats.ts's identical route: no frontend
	// caller passes `limit`/`skip`, every one expects the full matching set.
	const limit = Number(c.req.query("limit") ?? "10000");

	const where: Record<string, unknown> = {
		...(await accessibleDiagramIdsWhere(user)),
	};
	if (diagramId !== undefined) where.diagram_id = Number(diagramId);
	if (modelId !== undefined) where.model_id = Number(modelId);
	if (elementId !== undefined) where.element_id = elementId;

	const rows = await prisma.diagram_mitigations.findMany({
		where,
		skip,
		take: limit,
		...withDetails,
	});
	return c.json(rows.map((dm) => serializeDiagramMitigationWithDetails(dm)));
});

diagramMitigationsRouter.get("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const user = getCurrentUser(c);

	const dm = await prisma.diagram_mitigations.findUnique({
		where: { id },
		...withDetails,
	});
	if (!dm) {
		throw new HttpError(404, `DiagramMitigation with id ${id} not found`);
	}
	if (!canAccessProduct(user, dm.diagrams.products)) {
		throw new PermissionDenied(
			"Not authorized to access this diagram mitigation",
		);
	}
	return c.json(serializeDiagramMitigationWithDetails(dm));
});

diagramMitigationsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, DiagramMitigationCreateSchema);

	const diagram = await prisma.diagrams.findUnique({
		where: { id: body.diagram_id },
		include: { products: { include: { product_collaborators: true } } },
	});
	if (!diagram) {
		throw new HttpError(404, `Diagram with id ${body.diagram_id} not found`);
	}
	if (!canEditProduct(user, diagram.products)) {
		throw new PermissionDenied("Not authorized to modify this diagram");
	}

	const model = await prisma.models.findUnique({
		where: { id: body.model_id },
	});
	if (!model) {
		throw new HttpError(404, `Model with id ${body.model_id} not found`);
	}
	if (model.diagram_id !== body.diagram_id) {
		throw new HttpError(400, "Model does not belong to this diagram");
	}

	const mitigation = await prisma.mitigations.findUnique({
		where: { id: body.mitigation_id },
	});
	if (!mitigation) {
		throw new HttpError(
			404,
			`Mitigation with id ${body.mitigation_id} not found`,
		);
	}
	if (mitigation.framework_id !== model.framework_id) {
		throw new HttpError(
			400,
			"Mitigation framework does not match model framework",
		);
	}

	const existing = await prisma.diagram_mitigations.findFirst({
		where: {
			model_id: body.model_id,
			mitigation_id: body.mitigation_id,
			element_id: body.element_id,
			threat_id: body.threat_id,
		},
	});
	if (existing) {
		throw new HttpError(
			400,
			"This mitigation is already attached to this threat",
		);
	}

	const created = await prisma.diagram_mitigations.create({
		data: {
			diagram_id: body.diagram_id,
			model_id: body.model_id,
			mitigation_id: body.mitigation_id,
			threat_id: body.threat_id,
			element_id: body.element_id,
			element_type: body.element_type,
			status: body.status,
			comments: body.comments,
		},
	});

	await logEvent("mitigation_added", {
		entityType: "mitigation",
		entityName: mitigation.name,
		details: {
			diagram_mitigation_id: created.id,
			element_id: created.element_id,
		},
		productId: diagram.product_id,
		diagramId: created.diagram_id,
		userId: user.id,
	});

	return c.json(serializeDiagramMitigation(created), 201);
});

diagramMitigationsRouter.put("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const { data: body, raw } = await parseJsonBodyWithRaw(
		c,
		DiagramMitigationUpdateSchema,
	);

	const existing = await prisma.diagram_mitigations.findUnique({
		where: { id },
		include: {
			mitigations: true,
			diagrams: {
				include: { products: { include: { product_collaborators: true } } },
			},
		},
	});
	if (!existing) {
		throw new HttpError(404, `DiagramMitigation with id ${id} not found`);
	}
	if (!canEditProduct(user, existing.diagrams.products)) {
		throw new PermissionDenied(
			"Not authorized to modify this diagram mitigation",
		);
	}

	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];
	const updateData: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key in body) updateData[key] = (body as Record<string, unknown>)[key];
	}

	const statusChanged =
		"status" in updateData && updateData.status !== existing.status;
	const oldStatus = statusChanged ? existing.status : null;

	const updated = await prisma.diagram_mitigations.update({
		where: { id },
		data: updateData,
		include: { mitigations: true, diagrams: { include: { products: true } } },
	});

	if (statusChanged) {
		await logEvent("mitigation_status_changed", {
			entityType: "mitigation",
			entityName: updated.mitigations?.name ?? null,
			details: {
				diagram_mitigation_id: updated.id,
				old_status: oldStatus,
				new_status: updated.status,
			},
			productId: updated.diagrams.product_id,
			diagramId: updated.diagram_id,
			userId: user.id,
		});
	}

	return c.json(serializeDiagramMitigation(updated));
});

diagramMitigationsRouter.delete("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.diagram_mitigations.findUnique({
		where: { id },
		include: {
			mitigations: true,
			diagrams: {
				include: { products: { include: { product_collaborators: true } } },
			},
		},
	});
	if (!existing) {
		throw new HttpError(404, `DiagramMitigation with id ${id} not found`);
	}
	if (!canEditProduct(user, existing.diagrams.products)) {
		throw new PermissionDenied(
			"Not authorized to delete this diagram mitigation",
		);
	}

	const mitigationName = existing.mitigations?.name ?? null;
	const productId = existing.diagrams.product_id;
	const diagramId = existing.diagram_id;

	await prisma.diagram_mitigations.delete({ where: { id } });

	await logEvent("mitigation_removed", {
		entityType: "mitigation",
		entityName: mitigationName,
		details: { diagram_mitigation_id: id },
		productId,
		diagramId,
		userId: user.id,
	});

	return c.body(null, 204);
});
