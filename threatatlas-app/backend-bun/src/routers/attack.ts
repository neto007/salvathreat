/**
 * Port of `backend/app/routers/attack.py`.
 *
 * MITRE ATT&CK technique catalog and threat -> technique mapping. The
 * catalog is static bundled reference data; mappings from a user's diagram
 * threats to ATT&CK techniques are persisted so the threat model can express
 * "which adversary techniques does this threat correspond to".
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import {
	canAccessProduct,
	canEditProduct,
	PermissionDenied,
	requireStandardOrAdmin,
} from "../auth/permissions";
import {
	listTactics,
	searchTechniques,
	TECHNIQUES_BY_ID,
} from "../data/attack-techniques";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	AttachTechniqueRequestSchema,
	techniquePayload,
} from "../schemas/attack";
import { parseIntPathParam } from "../utils/fastapi-params";
import { parseJsonBody } from "../validate";

export const attackRouter = new Hono<AppEnv>();
attackRouter.use("*", requireAuth);

const diagramThreatWithProductInclude = {
	diagrams: {
		include: { products: { include: { product_collaborators: true } } },
	},
} as const;

async function loadDiagramThreat(diagramThreatId: number) {
	const dt = await prisma.diagram_threats.findUnique({
		where: { id: diagramThreatId },
		include: diagramThreatWithProductInclude,
	});
	if (!dt) {
		throw new HttpError(404, "Diagram threat not found");
	}
	return dt;
}

// ── Catalog (static reference data) ─────────────────────────────────────────

attackRouter.get("/techniques", async (c) => {
	// Browse the bundled ATT&CK technique catalog.
	const q = c.req.query("q") ?? null;
	const tactic = c.req.query("tactic") ?? null;
	return c.json(searchTechniques(q, tactic));
});

attackRouter.get("/tactics", async (c) => {
	// Distinct ATT&CK tactics present in the catalog.
	return c.json(listTactics());
});

// ── Threat <-> technique mappings ───────────────────────────────────────────

attackRouter.get("/diagram-threats/:diagramThreatId/techniques", async (c) => {
	// List ATT&CK techniques mapped to a diagram threat.
	const diagramThreatId = parseIntPathParam(
		"diagram_threat_id",
		c.req.param("diagramThreatId"),
	);
	const user = getCurrentUser(c);
	const dt = await loadDiagramThreat(diagramThreatId);
	if (!canAccessProduct(user, dt.diagrams.products)) {
		throw new PermissionDenied("Not authorized to access this threat");
	}
	const links = await prisma.diagram_threat_attack_techniques.findMany({
		where: { diagram_threat_id: diagramThreatId },
	});
	return c.json(links.map((link) => techniquePayload(link.technique_id)));
});

attackRouter.post("/diagram-threats/:diagramThreatId/techniques", async (c) => {
	// Map an ATT&CK technique to a diagram threat (idempotent).
	const diagramThreatId = parseIntPathParam(
		"diagram_threat_id",
		c.req.param("diagramThreatId"),
	);
	const user = getCurrentUser(c);
	// Body validation happens before the handler runs in FastAPI (a 422 for a
	// missing `technique_id` beats a 404/403 from inside the handler body) —
	// confirmed live: POST with `{}` against a nonexistent diagram_threat_id
	// still returns 422, not 404. Parse first to match.
	const body = await parseJsonBody(c, AttachTechniqueRequestSchema);
	requireStandardOrAdmin(user);
	const dt = await loadDiagramThreat(diagramThreatId);
	if (!canEditProduct(user, dt.diagrams.products)) {
		throw new PermissionDenied("Not authorized to modify this threat");
	}

	const techniqueId = body.technique_id.trim();
	if (!(techniqueId in TECHNIQUES_BY_ID)) {
		throw new HttpError(400, `Unknown ATT&CK technique '${techniqueId}'`);
	}

	const existing = await prisma.diagram_threat_attack_techniques.findFirst({
		where: { diagram_threat_id: diagramThreatId, technique_id: techniqueId },
	});
	if (existing) {
		return c.json(techniquePayload(techniqueId), 201);
	}

	await prisma.diagram_threat_attack_techniques.create({
		data: {
			diagram_threat_id: diagramThreatId,
			technique_id: techniqueId,
			created_by: user.id,
		},
	});
	return c.json(techniquePayload(techniqueId), 201);
});

attackRouter.delete(
	"/diagram-threats/:diagramThreatId/techniques/:techniqueId",
	async (c) => {
		// Remove an ATT&CK technique mapping from a diagram threat.
		const diagramThreatId = parseIntPathParam(
			"diagram_threat_id",
			c.req.param("diagramThreatId"),
		);
		const techniqueId = c.req.param("techniqueId");
		const user = getCurrentUser(c);
		requireStandardOrAdmin(user);
		const dt = await loadDiagramThreat(diagramThreatId);
		if (!canEditProduct(user, dt.diagrams.products)) {
			throw new PermissionDenied("Not authorized to modify this threat");
		}

		const link = await prisma.diagram_threat_attack_techniques.findFirst({
			where: { diagram_threat_id: diagramThreatId, technique_id: techniqueId },
		});
		if (link) {
			await prisma.diagram_threat_attack_techniques.delete({
				where: { id: link.id },
			});
		}
		return c.body(null, 204);
	},
);
