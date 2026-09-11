/** Port of `backend/app/schemas/invitation.py`. */
import { z } from "zod";
import { RoleSchema } from "./user";

export const InvitationCreateSchema = z.object({
	email: z.string().email(),
	role: RoleSchema.default("standard"),
});

export const InvitationAcceptSchema = z.object({
	username: z.string(),
	password: z.string(),
	full_name: z.string().nullable().optional().default(null),
});

/** Row shape needed to serialize an `InvitationResponse` — a Prisma `invitations` row. */
export interface InvitationRow {
	id: number;
	email: string;
	role: string;
	invited_by: number;
	is_accepted: boolean;
	expires_at: Date;
	created_at: Date;
	accepted_at: Date | null;
}

/** Field order matches `schemas/invitation.py::InvitationResponse` declaration order exactly. */
export function serializeInvitation(invitation: InvitationRow) {
	return {
		id: invitation.id,
		email: invitation.email,
		role: invitation.role,
		invited_by: invitation.invited_by,
		is_accepted: invitation.is_accepted,
		expires_at: invitation.expires_at.toISOString(),
		created_at: invitation.created_at.toISOString(),
		accepted_at: invitation.accepted_at
			? invitation.accepted_at.toISOString()
			: null,
	};
}

/**
 * Field order matches `schemas/invitation.py::InvitationDetail` — inherits
 * `InvitationResponse`'s fields (in the same order) then appends
 * `inviter_name`/`inviter_email`.
 */
export function serializeInvitationDetail(
	invitation: InvitationRow,
	inviter: { full_name: string | null; username: string; email: string } | null,
) {
	return {
		...serializeInvitation(invitation),
		inviter_name: inviter ? inviter.full_name || inviter.username : null,
		inviter_email: inviter ? inviter.email : null,
	};
}
