/**
 * Port of the base `Mitigation*` classes in `backend/app/schemas/mitigation.py`
 * (`MitigationBase`, `MitigationCreate`, `MitigationUpdate`, `Mitigation`).
 *
 * The `DiagramMitigation*` classes from the same Python file are out of scope
 * here — already ported in `schemas/diagram-mitigation.ts`.
 */
import { z } from "zod";

export const MitigationBaseSchema = z.object({
	name: z.string(),
	description: z.string().nullable().optional().default(null),
	category: z.string().nullable().optional().default(null),
	user_id: z.number().int().nullable().optional().default(null),
});

export const MitigationCreateSchema = MitigationBaseSchema.extend({
	framework_id: z.number().int(),
	is_custom: z.boolean().default(true),
});

/**
 * `MitigationUpdate(MitigationBase)`: `name` becomes optional and
 * `framework_id` is added. `is_custom` is intentionally absent (only exists
 * on `MitigationCreate`) — same quirk as `ThreatUpdateSchema`, ported as-is.
 */
export const MitigationUpdateSchema = MitigationBaseSchema.extend({
	name: z.string().nullable().optional().default(null),
	framework_id: z.number().int().nullable().optional().default(null),
});

/** Row shape needed to serialize a `Mitigation` response — a Prisma `mitigations` row. */
export interface MitigationRow {
	id: number;
	name: string;
	description: string | null;
	category: string | null;
	user_id: number | null;
	framework_id: number;
	is_custom: boolean;
	is_modified: boolean;
	original_name: string | null;
	original_description: string | null;
	original_category: string | null;
	created_at: Date;
	updated_at: Date;
	// Bun-only addition (catalog i18n) — see name_pt/description_pt on the
	// Prisma model. Not present in the Python schema this file otherwise
	// ports line-for-line.
	name_pt?: string | null;
	description_pt?: string | null;
	original_name_pt?: string | null;
	original_description_pt?: string | null;
}

/**
 * Field order matches `schemas/mitigation.py::Mitigation` declaration order
 * exactly. `locale`: see the identical note on `serializeThreat` (including
 * the original_name/original_description localization).
 */
export function serializeMitigation(
	mitigation: MitigationRow,
	locale?: string,
) {
	const usePt = locale === "pt" && mitigation.name_pt != null;
	const useOriginalPt = locale === "pt" && mitigation.original_name_pt != null;
	return {
		name: usePt ? (mitigation.name_pt as string) : mitigation.name,
		description: usePt
			? (mitigation.description_pt ?? null)
			: mitigation.description,
		category: mitigation.category,
		user_id: mitigation.user_id,
		id: mitigation.id,
		framework_id: mitigation.framework_id,
		is_custom: mitigation.is_custom,
		is_modified: mitigation.is_modified,
		original_name: useOriginalPt
			? (mitigation.original_name_pt as string)
			: mitigation.original_name,
		original_description: useOriginalPt
			? (mitigation.original_description_pt ?? null)
			: mitigation.original_description,
		original_category: mitigation.original_category,
		created_at: mitigation.created_at.toISOString(),
		updated_at: mitigation.updated_at.toISOString(),
	};
}
