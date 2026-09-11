/**
 * Port of the `DiagramThreat*` classes in `backend/app/schemas/threat.py`.
 *
 * NOTE: embeds its own narrow `Threat`/`Model` serializers rather than
 * importing from schemas/threat.ts or schemas/model.ts, because those are
 * being written concurrently by a parallel porting pass — see
 * docs/bun-migration-plan.md's parity philosophy. Once those land, this can
 * be refactored to reuse them (same field order already, so it's a safe
 * follow-up, not a behavior change).
 */
import { z } from "zod";

export const DiagramThreatCreateSchema = z.object({
  element_id: z.string(),
  element_type: z.string(),
  status: z.string().default("identified"),
  comments: z.string().nullable().optional().default(null),
  likelihood: z.number().int().min(1).max(5, "Score must be between 1 and 5").nullable().optional().default(null),
  impact: z.number().int().min(1).max(5, "Score must be between 1 and 5").nullable().optional().default(null),
  diagram_id: z.number().int(),
  model_id: z.number().int(),
  threat_id: z.number().int(),
});

export const DiagramThreatUpdateSchema = z.object({
  status: z.string().nullable().optional(),
  comments: z.string().nullable().optional(),
  likelihood: z.number().int().min(1).max(5, "Score must be between 1 and 5").nullable().optional(),
  impact: z.number().int().min(1).max(5, "Score must be between 1 and 5").nullable().optional(),
  acceptance_justification: z.string().nullable().optional(),
  acceptance_approver_id: z.number().int().nullable().optional(),
  acceptance_review_date: z.string().nullable().optional(),
  accepted_at: z.string().nullable().optional(),
  acceptance_review_status: z.string().nullable().optional(),
  acceptance_review_note: z.string().nullable().optional(),
  acceptance_reviewed_at: z.coerce.date().nullable().optional(),
});

export interface DiagramThreatRow {
  id: number;
  diagram_id: number;
  model_id: number;
  threat_id: number;
  element_id: string;
  element_type: string;
  status: string;
  comments: string | null;
  likelihood: number | null;
  impact: number | null;
  risk_score: number | null;
  severity: string | null;
  acceptance_justification: string | null;
  acceptance_approver_id: number | null;
  acceptance_review_date: Date | null;
  accepted_at: Date | null;
  acceptance_review_status: string | null;
  acceptance_review_note: string | null;
  acceptance_reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Field order matches `schemas/threat.py::DiagramThreat` exactly. */
export function serializeDiagramThreat(dt: DiagramThreatRow) {
  return {
    element_id: dt.element_id,
    element_type: dt.element_type,
    status: dt.status,
    comments: dt.comments,
    likelihood: dt.likelihood,
    impact: dt.impact,
    id: dt.id,
    diagram_id: dt.diagram_id,
    model_id: dt.model_id,
    threat_id: dt.threat_id,
    risk_score: dt.risk_score,
    severity: dt.severity,
    acceptance_justification: dt.acceptance_justification,
    acceptance_approver_id: dt.acceptance_approver_id,
    acceptance_review_date: dt.acceptance_review_date?.toISOString() ?? null,
    accepted_at: dt.accepted_at?.toISOString() ?? null,
    acceptance_review_status: dt.acceptance_review_status,
    acceptance_review_note: dt.acceptance_review_note,
    acceptance_reviewed_at: dt.acceptance_reviewed_at?.toISOString() ?? null,
    created_at: dt.created_at.toISOString(),
    updated_at: dt.updated_at.toISOString(),
  };
}

interface ThreatRow {
  id: number;
  framework_id: number;
  name: string;
  description: string | null;
  category: string | null;
  user_id: number | null;
  is_custom: boolean;
  is_modified: boolean;
  original_name: string | null;
  original_description: string | null;
  original_category: string | null;
  created_at: Date;
  updated_at: Date;
}

/** Field order matches `schemas/threat.py::Threat` exactly. */
function serializeThreat(t: ThreatRow) {
  return {
    name: t.name,
    description: t.description,
    category: t.category,
    user_id: t.user_id,
    id: t.id,
    framework_id: t.framework_id,
    is_custom: t.is_custom,
    is_modified: t.is_modified,
    original_name: t.original_name,
    original_description: t.original_description,
    original_category: t.original_category,
    created_at: t.created_at.toISOString(),
    updated_at: t.updated_at.toISOString(),
  };
}

interface ModelRow {
  id: number;
  diagram_id: number;
  framework_id: number;
  name: string;
  description: string | null;
  status: string;
  created_by: number | null;
  created_at: Date;
  completed_at: Date | null;
}

/** Field order matches `schemas/model.py::Model` exactly. */
function serializeModel(m: ModelRow) {
  return {
    name: m.name,
    description: m.description,
    id: m.id,
    diagram_id: m.diagram_id,
    framework_id: m.framework_id,
    status: m.status,
    created_by: m.created_by,
    created_at: m.created_at.toISOString(),
    completed_at: m.completed_at?.toISOString() ?? null,
  };
}

interface AcceptanceApprover {
  full_name: string | null;
  email: string;
}

/** Field order matches `schemas/threat.py::DiagramThreatWithDetails` exactly. */
export function serializeDiagramThreatWithDetails(
  dt: DiagramThreatRow & { threats: ThreatRow; models: ModelRow | null; users: AcceptanceApprover | null },
) {
  return {
    ...serializeDiagramThreat(dt),
    threat: serializeThreat(dt.threats),
    model: dt.models ? serializeModel(dt.models) : null,
    acceptance_approver_name: dt.users ? dt.users.full_name || dt.users.email : null,
  };
}
