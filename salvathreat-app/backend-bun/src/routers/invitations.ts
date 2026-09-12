/**
 * Port of `backend/app/routers/invitations.py` — admin-only invitation-based
 * user registration, plus two endpoints an unauthenticated visitor uses to
 * look up and accept an invitation (`GET /:token`, `POST /:token/accept`).
 *
 * `requireAuth`/`requireAdmin` are applied per-route rather than router-wide
 * (unlike most other routers) because those two endpoints are intentionally
 * public — same shape as `routers/auth.ts`.
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { getPasswordHash } from "../auth/password";
import { requireAdmin } from "../auth/permissions";
import { computeEffectiveRole } from "../auth/types";
import { settings } from "../config";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	InvitationAcceptSchema,
	InvitationCreateSchema,
	serializeInvitation,
	serializeInvitationDetail,
} from "../schemas/invitation";
import { parseBoolQueryParam } from "../schemas/threat";
// `parsePydanticJsonBody` (not the plain `validate.ts` helper) so an invalid
// `role` literal comes back as FastAPI's `literal_error` shape — same
// reasoning as `routers/collaborators.ts`/`routers/users.ts`.
import { parsePydanticJsonBody, serializeUser } from "../schemas/user";
import {
	sendInvitationEmail,
	sendInvitationReminderEmail,
	sendWelcomeEmail,
} from "../services/email";
import { parseJsonBody } from "../validate";

export const invitationsRouter = new Hono<AppEnv>();

const withInviter = {
	include: { users_invitations_invited_byTousers: true },
} as const;

/** Port of `Invitation.generate_token` (`secrets.token_urlsafe(48)` — a 64-char URL-safe string). */
function generateInvitationToken(): string {
	return randomBytes(48).toString("base64url");
}

invitationsRouter.post("/", requireAuth, async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);
	const { data } = await parsePydanticJsonBody(c, InvitationCreateSchema);

	// Check if user already exists
	const existingUser = await prisma.users.findUnique({
		where: { email: data.email },
	});
	if (existingUser) {
		throw new HttpError(400, "User with this email already exists");
	}

	// Check for existing pending invitation
	const existingInvitation = await prisma.invitations.findFirst({
		where: {
			email: data.email,
			is_accepted: false,
			expires_at: { gt: new Date() },
		},
	});
	if (existingInvitation) {
		throw new HttpError(400, "Active invitation already exists for this email");
	}

	// Create invitation
	const invitation = await prisma.invitations.create({
		data: {
			email: data.email,
			token: generateInvitationToken(),
			role: data.role,
			invited_by: currentUser.id,
			is_accepted: false,
			expires_at: new Date(
				Date.now() + settings.invitationExpireHours * 60 * 60 * 1000,
			),
		},
	});

	// Send invitation email
	try {
		await sendInvitationEmail(
			invitation.email,
			invitation.token,
			currentUser.fullName || currentUser.username,
			invitation.role,
		);
	} catch (e) {
		// Log error but don't fail the request
		// Admin can manually resend if needed
		console.log(
			`Failed to send invitation email: ${e instanceof Error ? e.message : String(e)}`,
		);
	}

	return c.json(serializeInvitation(invitation), 201);
});

invitationsRouter.get("/", requireAuth, async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);
	const includeExpired =
		parseBoolQueryParam("include_expired", c.req.query("include_expired")) ??
		false;
	const includeAccepted =
		parseBoolQueryParam("include_accepted", c.req.query("include_accepted")) ??
		false;

	const where: Record<string, unknown> = {};
	if (!includeAccepted) where.is_accepted = false;
	if (!includeExpired) where.expires_at = { gt: new Date() };

	const invitations = await prisma.invitations.findMany({
		where,
		orderBy: { created_at: "desc" },
	});
	return c.json(invitations.map(serializeInvitation));
});

invitationsRouter.get("/:token", async (c) => {
	const token = c.req.param("token");

	const invitation = await prisma.invitations.findUnique({
		where: { token },
		...withInviter,
	});

	if (!invitation) {
		throw new HttpError(404, "Invitation not found");
	}

	// Add inviter information
	const inviter = invitation.users_invitations_invited_byTousers;
	return c.json(serializeInvitationDetail(invitation, inviter));
});

invitationsRouter.post("/:token/accept", async (c) => {
	const token = c.req.param("token");
	const acceptData = await parseJsonBody(c, InvitationAcceptSchema);

	const invitation = await prisma.invitations.findUnique({ where: { token } });

	// Validate invitation
	if (!invitation) {
		throw new HttpError(404, "Invitation not found");
	}

	if (invitation.is_accepted) {
		throw new HttpError(400, "Invitation already accepted");
	}

	if (invitation.expires_at < new Date()) {
		throw new HttpError(400, "Invitation expired");
	}

	// Check username availability
	const existingUsername = await prisma.users.findUnique({
		where: { username: acceptData.username },
	});
	if (existingUsername) {
		throw new HttpError(400, "Username already taken");
	}

	// Create user
	const hashedPassword = await getPasswordHash(acceptData.password);
	const newUser = await prisma.$transaction(async (tx) => {
		const created = await tx.users.create({
			data: {
				email: invitation.email,
				username: acceptData.username,
				full_name: acceptData.full_name,
				hashed_password: hashedPassword,
				role: invitation.role,
				invited_by: invitation.invited_by,
				is_active: true,
				// SQLAlchemy applies this as a Python-side column default (see
				// `backend/app/models/user.py::is_superuser`), invisible to
				// `prisma db pull` — must be set explicitly here.
				is_superuser: false,
			},
		});

		// Mark invitation as accepted.
		//
		// NOTE (docs/bun-migration-findings.md #26): the Python source sets
		// `invitation.user_id = new_user.id` here, but at that point in
		// `accept_invitation` `new_user` has only been `db.add()`-ed, not
		// flushed — so `new_user.id` is still `None` and the column is
		// written as NULL, confirmed live against every invitation ever
		// accepted through the real Python endpoint. `user_id` isn't
		// exposed by `InvitationResponse`/`InvitationDetail`, so this has no
		// externally-observable effect, but per plan §4 rule 6 the bug is
		// preserved rather than silently fixed: `user_id` is intentionally
		// left unset below instead of passed as `created.id`.
		await tx.invitations.update({
			where: { id: invitation.id },
			data: { is_accepted: true, accepted_at: new Date() },
		});

		return created;
	});

	// Send welcome email
	try {
		await sendWelcomeEmail(
			newUser.email,
			newUser.username,
			newUser.full_name,
			newUser.role,
		);
	} catch (e) {
		// Log error but don't fail the registration
		console.warn(
			`Failed to send welcome email to ${newUser.email}: ${e instanceof Error ? e.message : String(e)}`,
		);
	}

	const authUser = {
		id: newUser.id,
		email: newUser.email,
		username: newUser.username,
		fullName: newUser.full_name,
		isActive: newUser.is_active,
		role: newUser.role,
		effectiveRole: computeEffectiveRole(newUser.role, []),
		ldapProvider: newUser.ldap_provider,
		createdAt: newUser.created_at,
		locale: newUser.locale,
	};
	return c.json(serializeUser(authUser), 201);
});

invitationsRouter.delete("/:invitationId", requireAuth, async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);
	const invitationId = Number(c.req.param("invitationId"));

	const invitation = await prisma.invitations.findUnique({
		where: { id: invitationId },
	});

	if (!invitation) {
		throw new HttpError(404, "Invitation not found");
	}

	await prisma.invitations.delete({ where: { id: invitationId } });
	return c.body(null, 204);
});

invitationsRouter.post("/:invitationId/resend", requireAuth, async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);
	const invitationId = Number(c.req.param("invitationId"));

	let invitation = await prisma.invitations.findUnique({
		where: { id: invitationId },
	});

	if (!invitation) {
		throw new HttpError(404, "Invitation not found");
	}

	if (invitation.is_accepted) {
		throw new HttpError(400, "Cannot resend accepted invitation");
	}

	// Extend expiration if expired
	if (invitation.expires_at < new Date()) {
		invitation = await prisma.invitations.update({
			where: { id: invitationId },
			data: {
				expires_at: new Date(
					Date.now() + settings.invitationExpireHours * 60 * 60 * 1000,
				),
			},
		});
	}

	// Resend email using reminder template
	try {
		await sendInvitationReminderEmail(
			invitation.email,
			invitation.token,
			currentUser.fullName || currentUser.username,
			invitation.role,
			invitation.expires_at,
		);
	} catch (e) {
		throw new HttpError(
			500,
			`Failed to send email: ${e instanceof Error ? e.message : String(e)}`,
		);
	}

	return c.json(serializeInvitation(invitation));
});
