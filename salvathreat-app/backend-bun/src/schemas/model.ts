/** Port of `backend/app/schemas/model.py`. */
import { z } from "zod";

/** Port of `app.models.model.ModelStatus`. */
export const ModelStatusSchema = z.enum([
	"in_progress",
	"completed",
	"archived",
]);
export type ModelStatusValue = z.infer<typeof ModelStatusSchema>;

export const ModelBaseSchema = z.object({
	name: z.string(),
	description: z.string().nullable().optional().default(null),
});

export const ModelCreateSchema = ModelBaseSchema.extend({
	diagram_id: z.number().int(),
	framework_id: z.number().int(),
});

/**
 * `ModelUpdate` is a standalone `BaseModel`, not `ModelBase`-derived — every
 * field defaults to `None`/absent means "leave unchanged". The router checks
 * `is not None` per field (no `exclude_unset`), so an explicit JSON `null`
 * behaves identically to omitting the key entirely — ported as-is.
 */
export const ModelUpdateSchema = z.object({
	name: z.string().nullable().optional().default(null),
	description: z.string().nullable().optional().default(null),
	status: ModelStatusSchema.nullable().optional().default(null),
	completed_at: z.coerce.date().nullable().optional().default(null),
});

/** Row shape needed to serialize a `Model` response — a Prisma `models` row. */
export interface ModelRow {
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

/**
 * Field order matches `schemas/model.py::ModelWithFramework` declaration
 * order exactly: `ModelBase`'s own fields (`name`, `description`) first,
 * then `Model`'s new fields, then `ModelWithFramework`'s own new fields.
 * Note there is no `updated_at` on this schema/table (unlike frameworks,
 * threats, mitigations) — `models` never had `onupdate=func.now()` in the
 * Python model, so no `@updatedAt` is expected in `schema.prisma` here.
 */
export function serializeModelWithFramework(
	model: ModelRow,
	frameworkName: string,
	threatCount: number,
	mitigationCount: number,
) {
	return {
		name: model.name,
		description: model.description,
		id: model.id,
		diagram_id: model.diagram_id,
		framework_id: model.framework_id,
		status: model.status,
		created_by: model.created_by,
		created_at: model.created_at.toISOString(),
		completed_at: model.completed_at ? model.completed_at.toISOString() : null,
		framework_name: frameworkName,
		threat_count: threatCount,
		mitigation_count: mitigationCount,
	};
}
