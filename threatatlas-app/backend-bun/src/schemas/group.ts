/** Port of `backend/app/schemas/group.py`. */
import { z } from "zod";

export const GroupRoleSchema = z.enum(["admin", "standard", "read_only"]);

export const GroupCreateSchema = z.object({
	name: z.string().min(1).max(128),
	description: z.string().max(500).nullable().optional().default(null),
	// `.pipe()` on a plain `z.string()` first: a required `z.enum(...)` alone
	// reports a missing key as `invalid_value` (the enum-membership check),
	// not `invalid_type`/"received undefined" — which `zodToFastApiDetail`
	// (errors.ts) needs to recognize it as Pydantic's "missing"/"Field
	// required" shape. Piping through `z.string()` first restores that
	// shape for the missing-key case; an invalid-but-present value still
	// falls through to errors.ts's generic fallback (a known partial-coverage
	// gap for enum mismatches, see docs/bun-migration-findings.md finding #5).
	role: z.string().pipe(GroupRoleSchema),
});

/**
 * `GroupUpdate` in Python has every field optional/nullable and the router
 * applies `model_dump(exclude_unset=True)` — only keys actually present in
 * the raw JSON body are applied (see `parseJsonBodyWithRaw` usage in
 * `routers/groups.ts`). This schema only needs to validate the *shape* of
 * whichever fields are present.
 */
export const GroupUpdateSchema = z.object({
	name: z.string().min(1).max(128).nullable().optional(),
	description: z.string().max(500).nullable().optional(),
	role: GroupRoleSchema.nullable().optional(),
});

export const GroupMemberUpdateSchema = z.object({
	user_ids: z.array(z.number().int()),
});

/** Row shape needed to serialize a group member — a Prisma `users` row. */
export interface GroupMemberRow {
	id: number;
	email: string;
	username: string;
	full_name: string | null;
}

/** Field order matches `schemas/group.py::GroupMember` declaration order exactly. */
export function serializeGroupMember(user: GroupMemberRow) {
	return {
		id: user.id,
		email: user.email,
		username: user.username,
		full_name: user.full_name,
	};
}

/** Row shape needed to serialize a `Group` response — a Prisma `groups` row. */
export interface GroupRow {
	id: number;
	name: string;
	description: string | null;
	role: string;
	scim_external_id: string | null;
	created_at: Date;
}

/** Field order matches `schemas/group.py::GroupRead` declaration order exactly. */
export function serializeGroup(group: GroupRow) {
	return {
		name: group.name,
		description: group.description,
		role: group.role,
		id: group.id,
		scim_external_id: group.scim_external_id,
		created_at: group.created_at.toISOString(),
	};
}

/** Field order matches `schemas/group.py::GroupDetail` declaration order exactly. */
export function serializeGroupDetail(
	group: GroupRow,
	members: GroupMemberRow[],
) {
	return {
		...serializeGroup(group),
		members: members.map(serializeGroupMember),
	};
}
