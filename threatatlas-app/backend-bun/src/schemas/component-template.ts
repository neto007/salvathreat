/** Port of the request/response models declared inline in `backend/app/routers/component_templates.py`. */
import { z } from "zod";

export const ComponentTemplateCreateSchema = z.object({
  name: z.string(),
  slug: z.string(),
  category: z.string(),
  node_type: z.string(),
  icon: z.string().nullable().optional().default(null),
  description: z.string().nullable().optional().default(null),
  threat_ids: z.array(z.number().int()).default([]),
  mitigation_ids: z.array(z.number().int()).default([]),
});

export const ComponentTemplateUpdateSchema = z.object({
  name: z.string().nullable().optional(),
  slug: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  node_type: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  threat_ids: z.array(z.number().int()).nullable().optional(),
  mitigation_ids: z.array(z.number().int()).nullable().optional(),
});

export const KBLinkPayloadSchema = z.object({
  threat_ids: z.array(z.number().int()).default([]),
  mitigation_ids: z.array(z.number().int()).default([]),
});

export const ApplyTemplateRequestSchema = z.object({
  diagram_id: z.number().int(),
  model_id: z.number().int(),
  element_id: z.string(),
  element_type: z.string().default("node"),
  threat_ids: z.array(z.number().int()).nullable().optional().default(null),
  mitigation_ids: z.array(z.number().int()).nullable().optional().default(null),
});

export interface ComponentTemplateRow {
  id: number;
  name: string;
  slug: string;
  category: string;
  node_type: string;
  icon: string | null;
  description: string | null;
  is_custom: boolean;
  is_modified: boolean;
  created_by: number | null;
  threats: unknown;
  mitigations: unknown;
}

/** Field order matches `ComponentTemplateListItem` exactly. */
export function serializeListItem(ct: ComponentTemplateRow, kbThreatCount: number | null = null) {
  const inlineThreats = Array.isArray(ct.threats) ? ct.threats : [];
  return {
    id: ct.id,
    name: ct.name,
    slug: ct.slug,
    category: ct.category,
    node_type: ct.node_type,
    icon: ct.icon,
    description: ct.description,
    threat_count: kbThreatCount ?? inlineThreats.length,
    is_custom: ct.is_custom,
    is_modified: ct.is_modified,
  };
}

export interface KBThreatItem {
  id: number;
  name: string;
  description: string | null;
  category: string | null;
  framework_id: number;
  framework_name: string;
}

export interface KBMitigationItem {
  id: number;
  name: string;
  description: string | null;
  category: string | null;
  framework_id: number;
  framework_name: string;
}

/** Field order matches `ComponentTemplateDetail` exactly. */
export function serializeDetail(
  ct: ComponentTemplateRow,
  kbThreats: KBThreatItem[],
  kbMitigations: KBMitigationItem[],
  inlineThreats: unknown[],
  inlineMitigations: unknown[],
) {
  return {
    id: ct.id,
    name: ct.name,
    slug: ct.slug,
    category: ct.category,
    node_type: ct.node_type,
    icon: ct.icon,
    description: ct.description,
    threats: kbThreats,
    mitigations: kbMitigations,
    inline_threats: inlineThreats,
    inline_mitigations: inlineMitigations,
    is_custom: ct.is_custom,
    is_modified: ct.is_modified,
    created_by: ct.created_by,
  };
}
