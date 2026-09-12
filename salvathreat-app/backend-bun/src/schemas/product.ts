/** Port of `backend/app/schemas/product.py`. */
import { z } from "zod";

export const ProductStatusSchema = z.enum([
	"design",
	"development",
	"testing",
	"deployment",
	"production",
]);

/** `_empty_to_none`: several optional string fields treat "" as absent, same as the Python validator. */
const emptyToNull = (v: unknown) =>
	typeof v === "string" && v.trim() === "" ? null : v;

const optionalString = (maxLength?: number) => {
	const base = maxLength ? z.string().max(maxLength) : z.string();
	return z.preprocess(emptyToNull, base.nullable().optional().default(null));
};

export const ProductBaseSchema = z.object({
	name: z.string(),
	description: z.string().nullable().optional().default(null),
	is_public: z.boolean().default(false),
	status: ProductStatusSchema.nullable().optional().default(null),
	repository_url: optionalString(500),
	confluence_url: optionalString(500),
	application_url: optionalString(500),
	business_area: z.string().max(200).nullable().optional().default(null),
	owner_name: z.string().max(200).nullable().optional().default(null),
	owner_email: z.preprocess(
		emptyToNull,
		z.string().email().nullable().optional().default(null),
	),
	jira_project_key: optionalString(50),
	reviewer: z.string().max(500).nullable().optional().default(null),
	contributors: z.string().nullable().optional().default(null),
});

export const ProductCreateSchema = ProductBaseSchema;

export const ProductUpdateSchema = ProductBaseSchema.partial();

/** Row shape needed to serialize a `Product` response — a Prisma `products` row. */
export interface ProductRow {
	id: number;
	name: string;
	description: string | null;
	is_public: boolean;
	status: string | null;
	repository_url: string | null;
	confluence_url: string | null;
	application_url: string | null;
	business_area: string | null;
	owner_name: string | null;
	owner_email: string | null;
	jira_project_key: string | null;
	reviewer: string | null;
	contributors: string | null;
	created_at: Date;
	updated_at: Date;
}

/** Field order matches `schemas/product.py::Product` declaration order exactly. */
export function serializeProduct(product: ProductRow, canEdit: boolean) {
	return {
		name: product.name,
		description: product.description,
		is_public: product.is_public,
		status: product.status,
		repository_url: product.repository_url,
		confluence_url: product.confluence_url,
		application_url: product.application_url,
		business_area: product.business_area,
		owner_name: product.owner_name,
		owner_email: product.owner_email,
		jira_project_key: product.jira_project_key,
		reviewer: product.reviewer,
		contributors: product.contributors,
		id: product.id,
		can_edit: canEdit,
		created_at: product.created_at.toISOString(),
		updated_at: product.updated_at.toISOString(),
	};
}
