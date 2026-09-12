/** Port of `backend/app/schemas/collaborator.py`. */
import { z } from "zod";

export const CollaboratorRoleSchema = z.enum(["owner", "editor", "viewer"]);

/** Port of `schemas/collaborator.py::CollaboratorAdd`. */
export const CollaboratorAddSchema = z.object({
	user_id: z.number().int(),
	role: CollaboratorRoleSchema.default("viewer"),
});

/** Port of `schemas/collaborator.py::CollaboratorUpdate`. */
export const CollaboratorUpdateSchema = z.object({
	role: CollaboratorRoleSchema,
});

/** Row shape needed to serialize a `CollaboratorWithDetails` response. */
export interface CollaboratorWithDetailsRow {
	id: number;
	product_id: number;
	user_id: number;
	role: string;
	added_by: number;
	added_at: Date;
	user_email: string;
	user_username: string;
	user_full_name: string | null;
	added_by_username: string;
}

/** Field order matches `schemas/collaborator.py::CollaboratorWithDetails` declaration order exactly (`CollaboratorResponse` fields, then its own). */
export function serializeCollaboratorWithDetails(
	row: CollaboratorWithDetailsRow,
) {
	return {
		id: row.id,
		product_id: row.product_id,
		user_id: row.user_id,
		role: row.role,
		added_by: row.added_by,
		added_at: row.added_at.toISOString(),
		user_email: row.user_email,
		user_username: row.user_username,
		user_full_name: row.user_full_name,
		added_by_username: row.added_by_username,
	};
}

/** Row shape for the `list_product_members` endpoint — a raw dict in Python, not a Pydantic model, so field order is whatever the `dict` literal declares. */
export interface ProductMemberRow {
	id: number;
	email: string;
	full_name: string | null;
	username: string;
}

export function serializeProductMember(row: ProductMemberRow) {
	return {
		id: row.id,
		email: row.email,
		full_name: row.full_name,
		username: row.username,
	};
}
