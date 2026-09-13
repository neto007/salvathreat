/**
 * Bun-only addition (not a port). Central data-asset catalog — see the
 * `data_assets` model comment in `prisma/schema.prisma` for the rationale.
 */
import { z } from "zod";

// Kept in sync by hand with `DATA_TAGS` in `ai/tools.ts` and
// `DATA_TAG_OPTIONS` in `frontend/src/components/DiagramRightPanel.tsx` —
// the same vocabulary a data flow's own `data_tags` use, so an asset's
// catalog classification and a flow's ad-hoc tags are directly comparable.
export const DATA_ASSET_TAGS = [
	"pii",
	"credentials",
	"financial",
	"health",
	"proprietary",
	"public",
] as const;

const TagsSchema = z
	.array(z.enum(DATA_ASSET_TAGS))
	.default([]);

export const DataAssetCreateSchema = z.object({
	name: z.string().min(1),
	description: z.string().nullable().optional().default(null),
	tags: TagsSchema,
});

export const DataAssetUpdateSchema = z.object({
	name: z.string().min(1).optional(),
	description: z.string().nullable().optional(),
	tags: TagsSchema.optional(),
});

export interface DataAssetRow {
	id: number;
	name: string;
	description: string | null;
	tags: unknown;
	created_by: number | null;
	created_at: Date;
	updated_at: Date;
}

export function serializeDataAsset(row: DataAssetRow) {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		tags: Array.isArray(row.tags) ? row.tags : [],
		created_by: row.created_by,
		created_at: row.created_at.toISOString(),
		updated_at: row.updated_at.toISOString(),
	};
}
