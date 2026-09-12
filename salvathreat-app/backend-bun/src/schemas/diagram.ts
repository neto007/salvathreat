/** Port of `backend/app/schemas/diagram.py`. */
import { z } from "zod";

export const DiagramBaseSchema = z.object({
  name: z.string(),
  description: z.string().nullable().optional().default(null),
  diagram_data: z.record(z.string(), z.unknown()).nullable().optional().default(null),
});

export const DiagramCreateSchema = DiagramBaseSchema.extend({
  product_id: z.number().int(),
});

export const DiagramUpdateSchema = DiagramBaseSchema.partial().extend({
  product_id: z.number().int().nullable().optional(),
  auto_version: z.boolean().nullable().optional(),
  version_comment: z.string().nullable().optional(),
  snapshot: z.string().nullable().optional(),
});

export interface DiagramRow {
  id: number;
  name: string;
  description: string | null;
  diagram_data: unknown;
  product_id: number;
  current_version: number;
  auto_version: boolean;
  created_at: Date;
  updated_at: Date;
}

/** Field order matches `schemas/diagram.py::Diagram` exactly. */
export function serializeDiagram(diagram: DiagramRow, canEdit: boolean) {
  return {
    name: diagram.name,
    description: diagram.description,
    diagram_data: diagram.diagram_data,
    id: diagram.id,
    product_id: diagram.product_id,
    can_edit: canEdit,
    current_version: diagram.current_version,
    auto_version: diagram.auto_version,
    created_at: diagram.created_at.toISOString(),
    updated_at: diagram.updated_at.toISOString(),
  };
}
