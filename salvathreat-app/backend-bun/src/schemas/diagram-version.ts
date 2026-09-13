/** Port of `backend/app/schemas/diagram_version.py`. */
import { z } from "zod";

export const VersionCreateRequestSchema = z.object({
  comment: z.string().nullable().optional().default(null),
});

export interface ThreatVersionRow {
  id: number;
  element_id: string;
  element_type: string;
  threat_id: number;
  status: string;
  comments: string | null;
  likelihood: number | null;
  impact: number | null;
  risk_score: number | null;
  severity: string | null;
  threats: { name: string } | null;
}

/** Field order matches `DiagramThreatVersionSnapshot` exactly. */
export function serializeThreatVersionSnapshot(row: ThreatVersionRow, nodeLabel: string | null = null) {
  return {
    id: row.id,
    element_id: row.element_id,
    element_type: row.element_type,
    threat_id: row.threat_id,
    status: row.status,
    comments: row.comments,
    likelihood: row.likelihood,
    impact: row.impact,
    risk_score: row.risk_score,
    severity: row.severity,
    threat_name: row.threats?.name ?? null,
    node_label: nodeLabel,
  };
}
export type ThreatVersionSnapshot = ReturnType<typeof serializeThreatVersionSnapshot>;

export interface MitigationVersionRow {
  id: number;
  element_id: string;
  element_type: string;
  mitigation_id: number;
  threat_id: number | null;
  status: string;
  comments: string | null;
  mitigations: { name: string } | null;
}

/** Field order matches `DiagramMitigationVersionSnapshot` exactly. */
export function serializeMitigationVersionSnapshot(row: MitigationVersionRow, nodeLabel: string | null = null) {
  return {
    id: row.id,
    element_id: row.element_id,
    element_type: row.element_type,
    mitigation_id: row.mitigation_id,
    threat_id: row.threat_id,
    status: row.status,
    comments: row.comments,
    mitigation_name: row.mitigations?.name ?? null,
    node_label: nodeLabel,
  };
}
export type MitigationVersionSnapshot = ReturnType<typeof serializeMitigationVersionSnapshot>;

export interface DiagramVersionRow {
  id: number;
  diagram_id: number;
  version_number: number;
  diagram_data: unknown;
  name: string;
  description: string | null;
  comment: string | null;
  created_at: Date;
  created_by: number | null;
  diagram_threat_versions: ThreatVersionRow[];
  diagram_mitigation_versions: MitigationVersionRow[];
}

/** Field order matches `DiagramVersion` (full snapshot) exactly. */
export function serializeDiagramVersion(v: DiagramVersionRow) {
  return {
    diagram_data: v.diagram_data,
    name: v.name,
    description: v.description,
    comment: v.comment,
    id: v.id,
    diagram_id: v.diagram_id,
    version_number: v.version_number,
    created_at: v.created_at.toISOString(),
    created_by: v.created_by,
    threat_versions: v.diagram_threat_versions.map((t) => serializeThreatVersionSnapshot(t)),
    mitigation_versions: v.diagram_mitigation_versions.map((m) => serializeMitigationVersionSnapshot(m)),
  };
}

/** Field order matches `DiagramVersionSummary` exactly. */
export function serializeVersionSummary(v: {
  id: number;
  diagram_id: number;
  version_number: number;
  name: string;
  comment: string | null;
  created_at: Date;
  diagram_data: unknown;
  diagram_threat_versions: { risk_score: number | null }[];
  diagram_mitigation_versions: unknown[];
}) {
  const data = (v.diagram_data ?? {}) as { nodes?: unknown[]; edges?: unknown[] };
  return {
    id: v.id,
    diagram_id: v.diagram_id,
    version_number: v.version_number,
    name: v.name,
    comment: v.comment,
    created_at: v.created_at.toISOString(),
    node_count: data.nodes?.length ?? 0,
    edge_count: data.edges?.length ?? 0,
    threat_count: v.diagram_threat_versions.length,
    mitigation_count: v.diagram_mitigation_versions.length,
    total_risk_score: v.diagram_threat_versions.reduce((sum, t) => sum + (t.risk_score ?? 0), 0),
  };
}
