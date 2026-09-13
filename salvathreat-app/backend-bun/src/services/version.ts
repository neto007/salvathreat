/** Port of `backend/app/services/version_service.py`. */
import { prisma } from "../database";
import type {
	MitigationVersionSnapshot,
	ThreatVersionSnapshot,
} from "../schemas/diagram-version";
import {
	serializeDiagramVersion,
	serializeMitigationVersionSnapshot,
	serializeThreatVersionSnapshot,
	serializeVersionSummary,
} from "../schemas/diagram-version";

const versionInclude = {
	diagram_threat_versions: { include: { threats: { select: { name: true } } } },
	diagram_mitigation_versions: {
		include: { mitigations: { select: { name: true } } },
	},
} as const;

export class VersionNotFound extends Error {}

/** Create a new version snapshot of the diagram. Mirrors `VersionService.create_version`. */
export async function createVersion(
	diagramId: number,
	comment: string | null,
	_userId: number,
) {
	const diagram = await prisma.diagrams.findUniqueOrThrow({
		where: { id: diagramId },
		include: { diagram_threats: true, diagram_mitigations: true },
	});

	const newVersionNumber = diagram.current_version + 1;

	const version = await prisma.$transaction(async (tx) => {
		const v = await tx.diagram_versions.create({
			data: {
				diagram_id: diagram.id,
				version_number: newVersionNumber,
				diagram_data: diagram.diagram_data ?? undefined,
				name: diagram.name,
				description: diagram.description,
				comment,
			},
		});

		for (const threat of diagram.diagram_threats) {
			await tx.diagram_threat_versions.create({
				data: {
					version_id: v.id,
					diagram_threat_id: threat.id,
					element_id: threat.element_id,
					element_type: threat.element_type,
					threat_id: threat.threat_id,
					status: threat.status,
					comments: threat.comments,
					likelihood: threat.likelihood,
					impact: threat.impact,
					risk_score: threat.risk_score,
					severity: threat.severity,
				},
			});
		}

		for (const mitigation of diagram.diagram_mitigations) {
			await tx.diagram_mitigation_versions.create({
				data: {
					version_id: v.id,
					diagram_mitigation_id: mitigation.id,
					element_id: mitigation.element_id,
					element_type: mitigation.element_type,
					mitigation_id: mitigation.mitigation_id,
					threat_id: mitigation.threat_id,
					status: mitigation.status,
					comments: mitigation.comments,
				},
			});
		}

		await tx.diagrams.update({
			where: { id: diagram.id },
			data: { current_version: newVersionNumber },
		});

		return v;
	});

	return prisma.diagram_versions.findUniqueOrThrow({
		where: { id: version.id },
		include: versionInclude,
	});
}

/** Restore diagram to a previous version (creates a new version). Mirrors `restore_version`. */
export async function restoreVersion(
	diagramId: number,
	versionNumber: number,
	userId: number,
) {
	const version = await prisma.diagram_versions.findUnique({
		where: {
			diagram_id_version_number: {
				diagram_id: diagramId,
				version_number: versionNumber,
			},
		},
	});
	if (!version) {
		throw new VersionNotFound(`Version ${versionNumber} not found`);
	}

	await prisma.diagrams.update({
		where: { id: diagramId },
		data: {
			diagram_data: version.diagram_data ?? undefined,
			name: version.name,
			description: version.description,
		},
	});

	let restoreComment = `Restored from version ${versionNumber}`;
	if (version.comment) restoreComment += ` (${version.comment})`;

	return createVersion(diagramId, restoreComment, userId);
}

interface ElementChange {
	element_id: string;
	element_type: "node" | "edge";
	change_type: "added" | "removed" | "modified";
	before?: Record<string, unknown> | null;
	after?: Record<string, unknown> | null;
}

interface ThreatChange {
	element_id: string;
	threat_id: number;
	change_type: "added" | "removed" | "modified";
	before?: ThreatVersionSnapshot | null;
	after?: ThreatVersionSnapshot | null;
	risk_score_delta: number;
}

interface MitigationChange {
	element_id: string;
	mitigation_id: number;
	change_type: "added" | "removed" | "modified";
	before?: MitigationVersionSnapshot | null;
	after?: MitigationVersionSnapshot | null;
}

function getItemLabel(
	item: Record<string, unknown> | undefined,
	defaultId: string,
): string {
	if (!item) return defaultId;
	const data = item.data as Record<string, unknown> | undefined;
	if (data && typeof data === "object") {
		const label = (data.label ?? data.name ?? data.display_name) as
			| string
			| undefined;
		if (label) return label;
	}
	return (item.label ?? item.name ?? item.display_name ?? defaultId) as string;
}

function deepEqual(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** Compare two versions and return their differences. Mirrors `compare_versions`. */
export async function compareVersions(
	diagramId: number,
	fromVersion: number,
	toVersion: number,
) {
	const [vFrom, vTo] = await Promise.all([
		prisma.diagram_versions.findUnique({
			where: {
				diagram_id_version_number: {
					diagram_id: diagramId,
					version_number: fromVersion,
				},
			},
			include: versionInclude,
		}),
		prisma.diagram_versions.findUnique({
			where: {
				diagram_id_version_number: {
					diagram_id: diagramId,
					version_number: toVersion,
				},
			},
			include: versionInclude,
		}),
	]);
	if (!vFrom || !vTo) {
		throw new VersionNotFound("One or both versions not found");
	}

	const fromData = (vFrom.diagram_data ?? {}) as {
		nodes?: Record<string, unknown>[];
		edges?: Record<string, unknown>[];
	};
	const toData = (vTo.diagram_data ?? {}) as {
		nodes?: Record<string, unknown>[];
		edges?: Record<string, unknown>[];
	};

	const fromNodes = new Map(
		(fromData.nodes ?? []).map((n) => [n.id as string, n]),
	);
	const toNodes = new Map((toData.nodes ?? []).map((n) => [n.id as string, n]));
	const fromEdges = new Map(
		(fromData.edges ?? []).map((e) => [e.id as string, e]),
	);
	const toEdges = new Map((toData.edges ?? []).map((e) => [e.id as string, e]));

	const fromLabelMap = new Map<string, string>();
	for (const n of fromData.nodes ?? [])
		if (n.id !== undefined)
			fromLabelMap.set(n.id as string, getItemLabel(n, n.id as string));
	for (const e of fromData.edges ?? [])
		if (e.id !== undefined)
			fromLabelMap.set(e.id as string, getItemLabel(e, e.id as string));

	const toLabelMap = new Map<string, string>();
	for (const n of toData.nodes ?? [])
		if (n.id !== undefined)
			toLabelMap.set(n.id as string, getItemLabel(n, n.id as string));
	for (const e of toData.edges ?? [])
		if (e.id !== undefined)
			toLabelMap.set(e.id as string, getItemLabel(e, e.id as string));

	const nodesAdded: ElementChange[] = [];
	const nodesRemoved: ElementChange[] = [];
	const nodesModified: ElementChange[] = [];
	for (const [nodeId, node] of toNodes) {
		if (!fromNodes.has(nodeId)) {
			nodesAdded.push({
				element_id: nodeId,
				element_type: "node",
				change_type: "added",
				after: node,
			});
		} else if (!deepEqual(node, fromNodes.get(nodeId))) {
			nodesModified.push({
				element_id: nodeId,
				element_type: "node",
				change_type: "modified",
				before: fromNodes.get(nodeId),
				after: node,
			});
		}
	}
	for (const [nodeId, node] of fromNodes) {
		if (!toNodes.has(nodeId))
			nodesRemoved.push({
				element_id: nodeId,
				element_type: "node",
				change_type: "removed",
				before: node,
			});
	}

	const edgesAdded: ElementChange[] = [];
	const edgesRemoved: ElementChange[] = [];
	const edgesModified: ElementChange[] = [];
	for (const [edgeId, edge] of toEdges) {
		if (!fromEdges.has(edgeId)) {
			edgesAdded.push({
				element_id: edgeId,
				element_type: "edge",
				change_type: "added",
				after: edge,
			});
		} else if (!deepEqual(edge, fromEdges.get(edgeId))) {
			edgesModified.push({
				element_id: edgeId,
				element_type: "edge",
				change_type: "modified",
				before: fromEdges.get(edgeId),
				after: edge,
			});
		}
	}
	for (const [edgeId, edge] of fromEdges) {
		if (!toEdges.has(edgeId))
			edgesRemoved.push({
				element_id: edgeId,
				element_type: "edge",
				change_type: "removed",
				before: edge,
			});
	}

	const fromThreats = new Map(
		vFrom.diagram_threat_versions.map((t) => [
			`${t.element_id}:${t.threat_id}`,
			t,
		]),
	);
	const toThreats = new Map(
		vTo.diagram_threat_versions.map((t) => [
			`${t.element_id}:${t.threat_id}`,
			t,
		]),
	);

	const fromTotalRiskScore = vFrom.diagram_threat_versions.reduce(
		(sum, t) => sum + (t.risk_score ?? 0),
		0,
	);
	const toTotalRiskScore = vTo.diagram_threat_versions.reduce(
		(sum, t) => sum + (t.risk_score ?? 0),
		0,
	);

	const threatsAdded: ThreatChange[] = [];
	const threatsModified: ThreatChange[] = [];
	const threatsRemoved: ThreatChange[] = [];

	for (const [key, threatTo] of toThreats) {
		const threatFrom = fromThreats.get(key);
		if (!threatFrom) {
			threatsAdded.push({
				element_id: threatTo.element_id,
				threat_id: threatTo.threat_id,
				change_type: "added",
				after: serializeThreatVersionSnapshot(
					threatTo,
					toLabelMap.get(threatTo.element_id) ?? threatTo.element_id,
				),
				risk_score_delta: threatTo.risk_score ?? 0,
			});
		} else if (
			threatFrom.status !== threatTo.status ||
			threatFrom.likelihood !== threatTo.likelihood ||
			threatFrom.impact !== threatTo.impact ||
			threatFrom.risk_score !== threatTo.risk_score ||
			threatFrom.severity !== threatTo.severity ||
			threatFrom.comments !== threatTo.comments
		) {
			threatsModified.push({
				element_id: threatTo.element_id,
				threat_id: threatTo.threat_id,
				change_type: "modified",
				before: serializeThreatVersionSnapshot(
					threatFrom,
					fromLabelMap.get(threatFrom.element_id) ?? threatFrom.element_id,
				),
				after: serializeThreatVersionSnapshot(
					threatTo,
					toLabelMap.get(threatTo.element_id) ?? threatTo.element_id,
				),
				risk_score_delta:
					(threatTo.risk_score ?? 0) - (threatFrom.risk_score ?? 0),
			});
		}
	}
	for (const [key, threatFrom] of fromThreats) {
		if (!toThreats.has(key)) {
			threatsRemoved.push({
				element_id: threatFrom.element_id,
				threat_id: threatFrom.threat_id,
				change_type: "removed",
				before: serializeThreatVersionSnapshot(
					threatFrom,
					fromLabelMap.get(threatFrom.element_id) ?? threatFrom.element_id,
				),
				risk_score_delta: -(threatFrom.risk_score ?? 0),
			});
		}
	}

	const fromMits = new Map(
		vFrom.diagram_mitigation_versions.map((m) => [
			`${m.element_id}:${m.mitigation_id}`,
			m,
		]),
	);
	const toMits = new Map(
		vTo.diagram_mitigation_versions.map((m) => [
			`${m.element_id}:${m.mitigation_id}`,
			m,
		]),
	);

	const mitigationsAdded: MitigationChange[] = [];
	const mitigationsModified: MitigationChange[] = [];
	const mitigationsRemoved: MitigationChange[] = [];

	for (const [key, mitTo] of toMits) {
		const snapTo = serializeMitigationVersionSnapshot(
			mitTo,
			toLabelMap.get(mitTo.element_id) ?? mitTo.element_id,
		);
		const mitFrom = fromMits.get(key);
		if (!mitFrom) {
			mitigationsAdded.push({
				element_id: mitTo.element_id,
				mitigation_id: mitTo.mitigation_id,
				change_type: "added",
				after: snapTo,
			});
		} else if (
			mitFrom.status !== mitTo.status ||
			mitFrom.comments !== mitTo.comments
		) {
			const snapFrom = serializeMitigationVersionSnapshot(
				mitFrom,
				fromLabelMap.get(mitFrom.element_id) ?? mitFrom.element_id,
			);
			mitigationsModified.push({
				element_id: mitTo.element_id,
				mitigation_id: mitTo.mitigation_id,
				change_type: "modified",
				before: snapFrom,
				after: snapTo,
			});
		}
	}
	for (const [key, mitFrom] of fromMits) {
		if (!toMits.has(key)) {
			const snapFrom = serializeMitigationVersionSnapshot(
				mitFrom,
				fromLabelMap.get(mitFrom.element_id) ?? mitFrom.element_id,
			);
			mitigationsRemoved.push({
				element_id: mitFrom.element_id,
				mitigation_id: mitFrom.mitigation_id,
				change_type: "removed",
				before: snapFrom,
			});
		}
	}

	return {
		from_version: fromVersion,
		to_version: toVersion,
		nodes_added: nodesAdded,
		nodes_removed: nodesRemoved,
		nodes_modified: nodesModified,
		edges_added: edgesAdded,
		edges_removed: edgesRemoved,
		edges_modified: edgesModified,
		threats_added: threatsAdded,
		threats_removed: threatsRemoved,
		threats_modified: threatsModified,
		mitigations_added: mitigationsAdded,
		mitigations_removed: mitigationsRemoved,
		mitigations_modified: mitigationsModified,
		total_risk_score_delta: toTotalRiskScore - fromTotalRiskScore,
		from_total_risk_score: fromTotalRiskScore,
		to_total_risk_score: toTotalRiskScore,
	};
}

export { serializeDiagramVersion, serializeVersionSummary };
