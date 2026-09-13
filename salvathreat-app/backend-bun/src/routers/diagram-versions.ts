/** Port of `backend/app/routers/diagram_versions.py`. */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import {
	canAccessProduct,
	canEditProduct,
	PermissionDenied,
} from "../auth/permissions";
import type { AuthUser } from "../auth/types";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import { VersionCreateRequestSchema } from "../schemas/diagram-version";
import {
	compareVersions,
	createVersion,
	restoreVersion,
	serializeDiagramVersion,
	serializeVersionSummary,
	VersionNotFound,
} from "../services/version";
import { parseJsonBody } from "../validate";

export const diagramVersionsRouter = new Hono<AppEnv>();
diagramVersionsRouter.use("*", requireAuth);

const withProductCollaborators = {
	include: { products: { include: { product_collaborators: true } } },
} as const;

async function checkDiagramAccess(diagramId: number, user: AuthUser) {
	const diagram = await prisma.diagrams.findUnique({
		where: { id: diagramId },
		...withProductCollaborators,
	});
	if (!diagram) {
		throw new HttpError(404, `Diagram with id ${diagramId} not found`);
	}
	if (!canAccessProduct(user, diagram.products)) {
		throw new PermissionDenied("Not authorized to access this diagram");
	}
	return diagram;
}

async function checkDiagramEdit(diagramId: number, user: AuthUser) {
	const diagram = await checkDiagramAccess(diagramId, user);
	if (!canEditProduct(user, diagram.products)) {
		throw new PermissionDenied("Not authorized to modify this diagram");
	}
	return diagram;
}

const versionInclude = {
	diagram_threat_versions: { include: { threats: { select: { name: true } } } },
	diagram_mitigation_versions: {
		include: { mitigations: { select: { name: true } } },
	},
} as const;

diagramVersionsRouter.get("/:diagramId/versions", async (c) => {
	const diagramId = Number(c.req.param("diagramId"));
	const user = getCurrentUser(c);
	await checkDiagramAccess(diagramId, user);

	const versions = await prisma.diagram_versions.findMany({
		where: { diagram_id: diagramId },
		orderBy: { version_number: "desc" },
		include: {
			diagram_threat_versions: { select: { risk_score: true } },
			diagram_mitigation_versions: { select: { id: true } },
		},
	});

	return c.json(versions.map((v) => serializeVersionSummary(v)));
});

diagramVersionsRouter.post("/:diagramId/versions", async (c) => {
	const diagramId = Number(c.req.param("diagramId"));
	const user = getCurrentUser(c);
	// Creating a snapshot mutates diagram history and therefore requires edit access.
	await checkDiagramEdit(diagramId, user);

	const body = await parseJsonBody(c, VersionCreateRequestSchema);
	const version = await createVersion(diagramId, body.comment, user.id);
	return c.json(serializeDiagramVersion(version), 201);
});

diagramVersionsRouter.get("/:diagramId/versions/compare", async (c) => {
	const diagramId = Number(c.req.param("diagramId"));
	const user = getCurrentUser(c);
	await checkDiagramAccess(diagramId, user);

	const fromVersion = Number(c.req.query("from_version"));
	const toVersion = Number(c.req.query("to_version"));

	try {
		const comparison = await compareVersions(diagramId, fromVersion, toVersion);
		return c.json(comparison);
	} catch (e) {
		if (e instanceof VersionNotFound) {
			throw new HttpError(404, e.message);
		}
		throw e;
	}
});

diagramVersionsRouter.post(
	"/:diagramId/versions/:versionNumber/restore",
	async (c) => {
		const diagramId = Number(c.req.param("diagramId"));
		const versionNumber = Number(c.req.param("versionNumber"));
		const user = getCurrentUser(c);
		// Restoring replaces the current canvas and therefore requires edit access.
		await checkDiagramEdit(diagramId, user);

		try {
			const newVersion = await restoreVersion(
				diagramId,
				versionNumber,
				user.id,
			);
			return c.json(serializeDiagramVersion(newVersion));
		} catch (e) {
			if (e instanceof VersionNotFound) {
				throw new HttpError(404, e.message);
			}
			throw e;
		}
	},
);

diagramVersionsRouter.get("/:diagramId/versions/:versionNumber", async (c) => {
	const diagramId = Number(c.req.param("diagramId"));
	const versionNumber = Number(c.req.param("versionNumber"));
	const user = getCurrentUser(c);
	// Reading history requires diagram access only.
	await checkDiagramAccess(diagramId, user);

	const version = await prisma.diagram_versions.findUnique({
		where: {
			diagram_id_version_number: {
				diagram_id: diagramId,
				version_number: versionNumber,
			},
		},
		include: versionInclude,
	});
	if (!version) {
		throw new HttpError(
			404,
			`Version ${versionNumber} not found for diagram ${diagramId}`,
		);
	}
	return c.json(serializeDiagramVersion(version));
});

diagramVersionsRouter.delete(
	"/:diagramId/versions/:versionNumber",
	async (c) => {
		const diagramId = Number(c.req.param("diagramId"));
		const versionNumber = Number(c.req.param("versionNumber"));
		const user = getCurrentUser(c);
		// Deleting history is a mutation and therefore requires edit access.
		await checkDiagramEdit(diagramId, user);

		const version = await prisma.diagram_versions.findUnique({
			where: {
				diagram_id_version_number: {
					diagram_id: diagramId,
					version_number: versionNumber,
				},
			},
		});
		if (!version) {
			throw new HttpError(
				404,
				`Version ${versionNumber} not found for diagram ${diagramId}`,
			);
		}

		await prisma.diagram_versions.delete({ where: { id: version.id } });
		return c.body(null, 204);
	},
);
