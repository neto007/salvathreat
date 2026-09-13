/** Port of `backend/app/routers/diagram_threats.py`. */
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
	DiagramThreatCreateSchema,
	DiagramThreatUpdateSchema,
	serializeDiagramThreat,
	serializeDiagramThreatWithDetails,
} from "../schemas/diagram-threat";
import { logEvent } from "../services/audit";
import {
	notifyApprovalDecided,
	notifyApprovalNeeded,
	notifyThreatAdded,
} from "../services/notifications";
import { calculateRisk } from "../services/risk";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const diagramThreatsRouter = new Hono<AppEnv>();
diagramThreatsRouter.use("*", requireAuth);

const withDetails = {
	include: {
		threats: true,
		models: true,
		users: { select: { full_name: true, email: true } },
		diagrams: {
			include: { products: { include: { product_collaborators: true } } },
		},
	},
} as const;

/** Thin wrapper kept for parity with the Python source (`calculate_risk_score_and_severity`). */
function calculateRiskScoreAndSeverity(
	likelihood: number | null,
	impact: number | null,
) {
	return calculateRisk(likelihood, impact);
}

/** Find the user who accepted the risk (via the audit log) and notify them of the review decision. */
async function notifyReviewDecision(
	diagramThreat: {
		id: number;
		threats: { name: string } | null;
		diagrams: { products: { id: number; name: string } };
	},
	reviewStatus: string,
	reviewer: AuthUser,
) {
	const threatName = diagramThreat.threats?.name ?? "Unknown";
	const product = diagramThreat.diagrams.products;
	const reviewerName = reviewer.fullName || reviewer.email;

	let accepterId: number | null = null;
	try {
		const events = await prisma.audit_events.findMany({
			where: { action: "threat_accepted" },
			orderBy: { created_at: "desc" },
			take: 200,
		});
		for (const event of events) {
			const details = (event.details ?? {}) as Record<string, unknown>;
			if (
				String(details.diagram_threat_id ?? "") === String(diagramThreat.id)
			) {
				accepterId = event.user_id;
				break;
			}
		}
	} catch {
		// best-effort
	}

	if (accepterId) {
		await notifyApprovalDecided(
			reviewerName,
			reviewStatus,
			threatName,
			accepterId,
			product ? `/products/${product.id}` : "/approvals",
		);
	}
}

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

diagramThreatsRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const diagramId = c.req.query("diagram_id");
	const modelId = c.req.query("model_id");
	const elementId = c.req.query("element_id");
	const skip = Number(c.req.query("skip") ?? "0");
	// No frontend caller passes `limit`/`skip` today — every one of them
	// (dashboard totals, per-diagram badge counts, the per-element Inspector
	// tab, product summaries) expects the FULL matching set back and filters/
	// aggregates over all of it. A 100-row default silently truncated that
	// for any diagram past ~100 threats — observed live: a diagram with 264
	// approved threats showed "no threats" for an element whose real rows
	// just didn't land in that first page. Kept overridable (still a real
	// limit, not `where` with no `take` at all) for if pagination is ever
	// actually built against this route.
	const limit = Number(c.req.query("limit") ?? "10000");

	const where: Record<string, unknown> = {
		...(await accessibleDiagramIdsWhere(user)),
	};
	if (diagramId !== undefined) where.diagram_id = Number(diagramId);
	if (modelId !== undefined) where.model_id = Number(modelId);
	if (elementId !== undefined) where.element_id = elementId;

	const rows = await prisma.diagram_threats.findMany({
		where,
		skip,
		take: limit,
		...withDetails,
	});
	return c.json(rows.map((dt) => serializeDiagramThreatWithDetails(dt)));
});

diagramThreatsRouter.get("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const user = getCurrentUser(c);

	const dt = await prisma.diagram_threats.findUnique({
		where: { id },
		...withDetails,
	});
	if (!dt) {
		throw new HttpError(404, `DiagramThreat with id ${id} not found`);
	}
	if (!canAccessProduct(user, dt.diagrams.products)) {
		throw new PermissionDenied("Not authorized to access this diagram threat");
	}
	return c.json(serializeDiagramThreatWithDetails(dt));
});

diagramThreatsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const body = await parseJsonBody(c, DiagramThreatCreateSchema);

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

	const threat = await prisma.threats.findUnique({
		where: { id: body.threat_id },
	});
	if (!threat) {
		throw new HttpError(404, `Threat with id ${body.threat_id} not found`);
	}
	if (threat.framework_id !== model.framework_id) {
		throw new HttpError(400, "Threat framework does not match model framework");
	}

	const existing = await prisma.diagram_threats.findFirst({
		where: {
			model_id: body.model_id,
			threat_id: body.threat_id,
			element_id: body.element_id,
		},
	});
	if (existing) {
		throw new HttpError(400, "This threat is already attached to this element");
	}

	const [riskScore, severity] = calculateRiskScoreAndSeverity(
		body.likelihood,
		body.impact,
	);

	const created = await prisma.diagram_threats.create({
		data: {
			diagram_id: body.diagram_id,
			model_id: body.model_id,
			threat_id: body.threat_id,
			element_id: body.element_id,
			element_type: body.element_type,
			status: body.status,
			comments: body.comments,
			likelihood: body.likelihood,
			impact: body.impact,
			risk_score: riskScore,
			severity,
		},
	});

	await logEvent("threat_added", {
		entityType: "threat",
		entityName: threat.name,
		details: { diagram_threat_id: created.id, element_id: created.element_id },
		productId: diagram.product_id,
		diagramId: created.diagram_id,
		userId: user.id,
	});

	await notifyThreatAdded(threat.name, diagram.name, diagram.products, user.id);

	return c.json(serializeDiagramThreat(created), 201);
});

diagramThreatsRouter.put("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);
	const { data: body, raw } = await parseJsonBodyWithRaw(
		c,
		DiagramThreatUpdateSchema,
	);

	const existing = await prisma.diagram_threats.findUnique({
		where: { id },
		include: {
			threats: true,
			diagrams: {
				include: { products: { include: { product_collaborators: true } } },
			},
		},
	});
	if (!existing) {
		throw new HttpError(404, `DiagramThreat with id ${id} not found`);
	}
	if (!canEditProduct(user, existing.diagrams.products)) {
		throw new PermissionDenied("Not authorized to modify this diagram threat");
	}

	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];
	const updateData: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key in body) updateData[key] = (body as Record<string, unknown>)[key];
	}

	if ("likelihood" in updateData || "impact" in updateData) {
		const likelihood = (
			"likelihood" in updateData ? updateData.likelihood : existing.likelihood
		) as number | null;
		const impact = (
			"impact" in updateData ? updateData.impact : existing.impact
		) as number | null;
		const [riskScore, severity] = calculateRiskScoreAndSeverity(
			likelihood,
			impact,
		);
		updateData.risk_score = riskScore;
		updateData.severity = severity;
	}

	if (updateData.acceptance_review_date) {
		const parsed = new Date(updateData.acceptance_review_date as string);
		updateData.acceptance_review_date = Number.isNaN(parsed.getTime())
			? null
			: parsed;
	}
	if (updateData.accepted_at) {
		const parsed = new Date(updateData.accepted_at as string);
		updateData.accepted_at = Number.isNaN(parsed.getTime()) ? null : parsed;
	}

	const statusChanged =
		"status" in updateData && updateData.status !== existing.status;
	const oldStatus = statusChanged ? existing.status : null;
	const becomingAccepted = statusChanged && updateData.status === "accepted";

	if (
		becomingAccepted &&
		!existing.accepted_at &&
		!("accepted_at" in updateData)
	) {
		updateData.accepted_at = new Date();
	}

	const reviewStatus = updateData.acceptance_review_status as
		| string
		| undefined;
	if (reviewStatus === "approved" || reviewStatus === "rejected") {
		updateData.acceptance_reviewed_at = new Date();
		if (reviewStatus === "rejected") {
			updateData.status = "identified";
			updateData.accepted_at = null;
			updateData.acceptance_justification = null;
			updateData.acceptance_approver_id = null;
			updateData.acceptance_review_date = null;
		}
	}

	const updated = await prisma.diagram_threats.update({
		where: { id },
		data: updateData,
		include: { threats: true, diagrams: { include: { products: true } } },
	});

	if (statusChanged) {
		await logEvent("threat_status_changed", {
			entityType: "threat",
			entityName: updated.threats?.name ?? null,
			details: {
				diagram_threat_id: updated.id,
				old_status: oldStatus,
				new_status: updated.status,
			},
			productId: updated.diagrams.product_id,
			diagramId: updated.diagram_id,
			userId: user.id,
		});
	}

	if (becomingAccepted) {
		await logEvent("threat_accepted", {
			entityType: "threat",
			entityName: updated.threats?.name ?? null,
			details: {
				diagram_threat_id: updated.id,
				justification: updated.acceptance_justification,
				approver_id: updated.acceptance_approver_id,
			},
			productId: updated.diagrams.product_id,
			diagramId: updated.diagram_id,
			userId: user.id,
		});

		if (updated.acceptance_approver_id) {
			try {
				await notifyApprovalNeeded(
					updated.threats?.name ?? "Unknown",
					updated.diagrams.products.name,
					updated.diagrams.name,
					updated.acceptance_approver_id,
					"/approvals",
				);
			} catch {
				// best-effort
			}
		}
	}

	if (reviewStatus === "approved") {
		await logEvent("acceptance_approved", {
			entityType: "threat",
			entityName: updated.threats?.name ?? null,
			details: {
				diagram_threat_id: updated.id,
				note: updated.acceptance_review_note,
			},
			productId: updated.diagrams.product_id,
			diagramId: updated.diagram_id,
			userId: user.id,
		});
		try {
			const full = await prisma.diagram_threats.findUniqueOrThrow({
				where: { id: updated.id },
				include: { threats: true, diagrams: { include: { products: true } } },
			});
			await notifyReviewDecision(full, reviewStatus, user);
		} catch {
			// best-effort
		}
	} else if (reviewStatus === "rejected") {
		await logEvent("acceptance_rejected", {
			entityType: "threat",
			entityName: updated.threats?.name ?? null,
			details: {
				diagram_threat_id: updated.id,
				note: updated.acceptance_review_note,
			},
			productId: updated.diagrams.product_id,
			diagramId: updated.diagram_id,
			userId: user.id,
		});
		try {
			const full = await prisma.diagram_threats.findUniqueOrThrow({
				where: { id: updated.id },
				include: { threats: true, diagrams: { include: { products: true } } },
			});
			await notifyReviewDecision(full, reviewStatus, user);
		} catch {
			// best-effort
		}
	}

	return c.json(serializeDiagramThreat(updated));
});

diagramThreatsRouter.delete("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const user = getCurrentUser(c);
	requireStandardOrAdmin(user);

	const existing = await prisma.diagram_threats.findUnique({
		where: { id },
		include: {
			threats: true,
			diagrams: {
				include: { products: { include: { product_collaborators: true } } },
			},
		},
	});
	if (!existing) {
		throw new HttpError(404, `DiagramThreat with id ${id} not found`);
	}
	if (!canEditProduct(user, existing.diagrams.products)) {
		throw new PermissionDenied("Not authorized to delete this diagram threat");
	}

	const threatName = existing.threats?.name ?? null;
	const productId = existing.diagrams.product_id;
	const diagramId = existing.diagram_id;

	await prisma.diagram_threats.delete({ where: { id } });

	await logEvent("threat_removed", {
		entityType: "threat",
		entityName: threatName,
		details: { diagram_threat_id: id },
		productId,
		diagramId,
		userId: user.id,
	});

	return c.body(null, 204);
});
