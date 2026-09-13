/**
 * Port of the `DiagramMitigation*` classes in `backend/app/schemas/mitigation.py`.
 * See the note at the top of `diagram-threat.ts` about why `Mitigation`/`Model`
 * are serialized locally instead of imported.
 */
import { z } from "zod";

export const DiagramMitigationCreateSchema = z.object({
  element_id: z.string(),
  element_type: z.string(),
  status: z.string().default("proposed"),
  comments: z.string().nullable().optional().default(null),
  diagram_id: z.number().int(),
  model_id: z.number().int(),
  mitigation_id: z.number().int(),
  threat_id: z.number().int().nullable().optional().default(null),
});

export const DiagramMitigationUpdateSchema = z.object({
  status: z.string().nullable().optional(),
  comments: z.string().nullable().optional(),
});

export interface DiagramMitigationRow {
  id: number;
  diagram_id: number;
  model_id: number;
  mitigation_id: number;
  threat_id: number | null;
  element_id: string;
  element_type: string;
  status: string;
  comments: string | null;
  created_at: Date;
  updated_at: Date;
}

/** Field order matches `schemas/mitigation.py::DiagramMitigation` exactly. */
export function serializeDiagramMitigation(dm: DiagramMitigationRow) {
  return {
    element_id: dm.element_id,
    element_type: dm.element_type,
    status: dm.status,
    comments: dm.comments,
    id: dm.id,
    diagram_id: dm.diagram_id,
    model_id: dm.model_id,
    mitigation_id: dm.mitigation_id,
    threat_id: dm.threat_id,
    created_at: dm.created_at.toISOString(),
    updated_at: dm.updated_at.toISOString(),
  };
}

interface MitigationRow {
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

/** Field order matches `schemas/mitigation.py::Mitigation` exactly. */
function serializeMitigation(m: MitigationRow) {
  return {
    name: m.name,
    description: m.description,
    category: m.category,
    user_id: m.user_id,
    id: m.id,
    framework_id: m.framework_id,
    is_custom: m.is_custom,
    is_modified: m.is_modified,
    original_name: m.original_name,
    original_description: m.original_description,
    original_category: m.original_category,
    created_at: m.created_at.toISOString(),
    updated_at: m.updated_at.toISOString(),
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

/** Field order matches `schemas/mitigation.py::DiagramMitigationWithDetails` exactly. */
export function serializeDiagramMitigationWithDetails(dm: DiagramMitigationRow & { mitigations: MitigationRow; models: ModelRow | null }) {
  return {
    ...serializeDiagramMitigation(dm),
    mitigation: serializeMitigation(dm.mitigations),
    model: dm.models ? serializeModel(dm.models) : null,
  };
}
