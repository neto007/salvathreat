/** Port of `backend/app/schemas/framework.py`. */
import { z } from "zod";

export const FrameworkBaseSchema = z.object({
	name: z.string().nullable().optional().default(null),
	description: z.string().nullable().optional().default(null),
	is_custom: z.boolean().default(false),
	user_id: z.number().int().nullable().optional().default(null),
});

/** `name` becomes required on create — everything else keeps `FrameworkBase`'s defaults. */
export const FrameworkCreateSchema = FrameworkBaseSchema.extend({
	name: z.string(),
});

/** `FrameworkUpdate(FrameworkBase): pass` — identical shape to the base schema. */
export const FrameworkUpdateSchema = FrameworkBaseSchema;

/** Row shape needed to serialize a `Framework` response — a Prisma `frameworks` row. */
export interface FrameworkRow {
	id: number;
	name: string;
	description: string | null;
	is_custom: boolean;
	user_id: number | null;
	created_at: Date;
	updated_at: Date;
}

/** Field order matches `schemas/framework.py::Framework` declaration order exactly. */
export function serializeFramework(framework: FrameworkRow) {
	return {
		name: framework.name,
		description: framework.description,
		is_custom: framework.is_custom,
		user_id: framework.user_id,
		id: framework.id,
		created_at: framework.created_at.toISOString(),
		updated_at: framework.updated_at.toISOString(),
	};
}
