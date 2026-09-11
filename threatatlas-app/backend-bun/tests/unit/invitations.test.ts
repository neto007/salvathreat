/**
 * Real HTTP contract tests for `routers/invitations.ts`, against a throwaway
 * Hono instance (per docs/bun-migration-plan.md — `src/main.ts` is wired up
 * by the coordinating session, not here) and the actual shared Postgres
 * database used by the Python backend.
 *
 * The real Python endpoints were curled live against `:8001` to capture the
 * exact response shapes/error bodies this suite asserts against (field
 * order, 400 vs 404 vs 422, the `require_admin` gate on
 * create/list/revoke/resend but not on the two public token endpoints).
 *
 * No real SMTP: `services/email.ts`'s `__setTransporterForTests` injects a
 * fake `sendMail` that just records calls, so this never touches a real
 * mail server (none is configured in this dev environment) and can't be
 * flaky because of it. Tests assert the code path that would send an email
 * is reached (a `sentEmails` entry appears) and that the endpoint's
 * "best-effort" contract holds even when the fake transport rejects.
 *
 * Fixtures: emails/usernames all prefixed `bun-test-invite-`. Cleans up
 * every invitation and every user (including the one created by the
 * `POST /:token/accept` test) it creates, in FK-safe order, in `afterAll`
 * (see docs/bun-migration-findings.md #12/#13 on leaked side-effect rows).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessToken } from "../../src/auth/jwt";
import { prisma } from "../../src/database";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { invitationsRouter } from "../../src/routers/invitations";
import { __setTransporterForTests } from "../../src/services/email";

const app = new Hono<AppEnv>();
app.onError(errorHandler);
app.route("/api/invitations", invitationsRouter);

const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
const emailFor = (label: string) =>
	`bun-test-invite-${label}-${suffix}@t.example`;

let adminId: number;
let adminToken: string;
let standardToken: string;

const createdUserIds: number[] = [];
const createdInvitationIds: number[] = [];

interface SentEmail {
	to: string;
	subject: string;
	html: string;
}
let sentEmails: SentEmail[] = [];
let rejectNextSend = false;

beforeAll(async () => {
	const admin = await prisma.users.findFirstOrThrow({
		where: { email: "admin@acme.com" },
	});
	adminId = admin.id;
	adminToken = await createAccessToken({ sub: String(admin.id) });

	const standard = await prisma.users.create({
		data: {
			email: emailFor("standard"),
			username: `bun-test-invite-standard-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	createdUserIds.push(standard.id);
	standardToken = await createAccessToken({ sub: String(standard.id) });

	__setTransporterForTests({
		sendMail: async (opts: {
			to?: string;
			subject?: string;
			html?: string;
		}) => {
			if (rejectNextSend) {
				rejectNextSend = false;
				throw new Error("simulated SMTP failure");
			}
			sentEmails.push({
				to: String(opts.to ?? ""),
				subject: String(opts.subject ?? ""),
				html: String(opts.html ?? ""),
			});
			return { messageId: "fake" };
		},
	});
});

afterAll(async () => {
	__setTransporterForTests(null);
	// Invitations first (no FK back to users other than invited_by/user_id,
	// but deleting invitations before users avoids any ordering surprises).
	await prisma.invitations
		.deleteMany({ where: { id: { in: createdInvitationIds } } })
		.catch(() => {});
	await prisma.invitations
		.deleteMany({ where: { email: { startsWith: "bun-test-invite-" } } })
		.catch(() => {});
	await prisma.users
		.deleteMany({ where: { id: { in: createdUserIds } } })
		.catch(() => {});
	await prisma.users
		.deleteMany({ where: { email: { startsWith: "bun-test-invite-" } } })
		.catch(() => {});
});

async function authed(path: string, token: string, init: RequestInit = {}) {
	return app.request(path, {
		...init,
		headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
	});
}

async function createInvitation(email: string, role?: string) {
	const res = await authed("/api/invitations", adminToken, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(role ? { email, role } : { email }),
	});
	if (res.status === 201) {
		const body = (await res.json()) as { id: number };
		createdInvitationIds.push(body.id);
		return { res, body };
	}
	return { res, body: await res.json() };
}

describe("authorization", () => {
	test("POST / without auth is 401", async () => {
		const res = await app.request("/api/invitations", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: emailFor("noauth") }),
		});
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ detail: "Not authenticated" });
	});

	test("POST / as standard user is 403 with the admin-required detail", async () => {
		const res = await authed("/api/invitations", standardToken, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: emailFor("std-create") }),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail: "Admin role required for this action",
		});
	});

	test("GET / as standard user is 403", async () => {
		const res = await authed("/api/invitations", standardToken);
		expect(res.status).toBe(403);
	});

	test("DELETE /:id as standard user is 403", async () => {
		const res = await authed("/api/invitations/1", standardToken, {
			method: "DELETE",
		});
		expect(res.status).toBe(403);
	});

	test("POST /:id/resend as standard user is 403", async () => {
		const res = await authed("/api/invitations/1/resend", standardToken, {
			method: "POST",
		});
		expect(res.status).toBe(403);
	});
});

describe("create", () => {
	test("creates an invitation with default role, correct field order/expiry, and attempts the email send", async () => {
		const email = emailFor("create-1");
		const before = Date.now();
		sentEmails = [];
		const { res, body } = await createInvitation(email);
		expect(res.status).toBe(201);
		expect(Object.keys(body as object)).toEqual([
			"id",
			"email",
			"role",
			"invited_by",
			"is_accepted",
			"expires_at",
			"created_at",
			"accepted_at",
		]);
		const inv = body as {
			email: string;
			role: string;
			invited_by: number;
			is_accepted: boolean;
			expires_at: string;
			accepted_at: string | null;
		};
		expect(inv.email).toBe(email);
		expect(inv.role).toBe("standard"); // default, matches InvitationCreate.role
		expect(inv.invited_by).toBe(adminId);
		expect(inv.is_accepted).toBe(false);
		expect(inv.accepted_at).toBeNull();

		// Expiry matches settings.invitationExpireHours (default 168h = 7 days), within a small tolerance.
		const expiresAt = new Date(inv.expires_at).getTime();
		const expectedHours = Number(Bun.env.INVITATION_EXPIRE_HOURS ?? "168");
		const expectedMs = before + expectedHours * 60 * 60 * 1000;
		expect(Math.abs(expiresAt - expectedMs)).toBeLessThan(5000);

		// Token stored in DB: 64-char URL-safe string (secrets.token_urlsafe(48) equivalent).
		const row = await prisma.invitations.findUniqueOrThrow({
			where: { id: (body as { id: number }).id },
		});
		expect(row.token).toMatch(/^[A-Za-z0-9_-]{64}$/);

		// Best-effort invitation email: the send path was reached.
		expect(sentEmails.length).toBe(1);
		expect(sentEmails[0]?.to).toBe(email);
		expect(sentEmails[0]?.subject).toBe("You're Invited to ThreatAtlas 🎉");
		expect(sentEmails[0]?.html).toContain(`/accept-invitation/${row.token}`);
	});

	test("accepts an explicit role", async () => {
		const email = emailFor("create-role");
		const { res, body } = await createInvitation(email, "admin");
		expect(res.status).toBe(201);
		expect((body as { role: string }).role).toBe("admin");
	});

	test("rejects an invalid role with a 422 matching Pydantic's literal_error shape", async () => {
		const res = await authed("/api/invitations", adminToken, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: emailFor("bad-role"), role: "superadmin" }),
		});
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			detail: Array<{ type: string; loc: string[]; msg: string }>;
		};
		expect(body.detail[0]).toMatchObject({
			type: "literal_error",
			loc: ["body", "role"],
			msg: "Input should be 'admin', 'standard' or 'read_only'",
		});
	});

	test("409/400: rejects a duplicate active invitation for the same email", async () => {
		const email = emailFor("dup");
		const first = await createInvitation(email);
		expect(first.res.status).toBe(201);
		const second = await createInvitation(email);
		expect(second.res.status).toBe(400);
		expect(second.body).toEqual({
			detail: "Active invitation already exists for this email",
		});
	});

	test("400: rejects an email that already belongs to a user", async () => {
		const { res, body } = await createInvitation("admin@acme.com");
		expect(res.status).toBe(400);
		expect(body).toEqual({ detail: "User with this email already exists" });
	});

	test("still returns 201 even when the email transport rejects (best-effort, never fails the request)", async () => {
		rejectNextSend = true;
		const { res } = await createInvitation(emailFor("create-email-fails"));
		expect(res.status).toBe(201);
	});
});

describe("list", () => {
	test("excludes accepted/expired invitations by default, includes them via query flags", async () => {
		const email = emailFor("list-1");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;

		const defaultList = await authed("/api/invitations", adminToken);
		const defaultBody = (await defaultList.json()) as Array<{ id: number }>;
		expect(defaultBody.some((i) => i.id === id)).toBe(true);

		await prisma.invitations.update({
			where: { id },
			data: { is_accepted: true },
		});
		const afterAccept = await authed("/api/invitations", adminToken);
		const afterAcceptBody = (await afterAccept.json()) as Array<{ id: number }>;
		expect(afterAcceptBody.some((i) => i.id === id)).toBe(false);

		const withAccepted = await authed(
			"/api/invitations?include_accepted=true",
			adminToken,
		);
		const withAcceptedBody = (await withAccepted.json()) as Array<{
			id: number;
		}>;
		expect(withAcceptedBody.some((i) => i.id === id)).toBe(true);

		// Reset for other assertions / cleanup expectations.
		await prisma.invitations.update({
			where: { id },
			data: { is_accepted: false },
		});
	});

	test("invalid boolean query param is a 422 bool_parsing error", async () => {
		const res = await authed(
			"/api/invitations?include_expired=notabool",
			adminToken,
		);
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			detail: Array<{ type: string; loc: string[] }>;
		};
		expect(body.detail[0]).toMatchObject({
			type: "bool_parsing",
			loc: ["query", "include_expired"],
		});
	});
});

describe("get by token (public)", () => {
	test("200 with inviter info appended, no auth required", async () => {
		const email = emailFor("get-1");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;
		const row = await prisma.invitations.findUniqueOrThrow({ where: { id } });

		const res = await app.request(`/api/invitations/${row.token}`);
		expect(res.status).toBe(200);
		const detail = (await res.json()) as Record<string, unknown>;
		expect(Object.keys(detail)).toEqual([
			"id",
			"email",
			"role",
			"invited_by",
			"is_accepted",
			"expires_at",
			"created_at",
			"accepted_at",
			"inviter_name",
			"inviter_email",
		]);
		expect(detail.inviter_email).toBe("admin@acme.com");
	});

	test("404 for an unknown token", async () => {
		const res = await app.request("/api/invitations/this-token-does-not-exist");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Invitation not found" });
	});
});

describe("accept (public)", () => {
	test("422 when username/password are missing", async () => {
		const email = emailFor("accept-missing");
		const { body } = await createInvitation(email);
		const row = await prisma.invitations.findUniqueOrThrow({
			where: { id: (body as { id: number }).id },
		});

		const res = await app.request(`/api/invitations/${row.token}/accept`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(422);
		const detail = (await res.json()) as {
			detail: Array<{ type: string; loc: string[] }>;
		};
		expect(detail.detail).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: "missing", loc: ["body", "username"] }),
				expect.objectContaining({ type: "missing", loc: ["body", "password"] }),
			]),
		);
	});

	test("creates the user, marks the invitation accepted, sends the welcome email, and returns the User shape", async () => {
		const email = emailFor("accept-ok");
		const { body } = await createInvitation(email, "standard");
		const invitationId = (body as { id: number }).id;
		const row = await prisma.invitations.findUniqueOrThrow({
			where: { id: invitationId },
		});
		const username = `bun-test-invite-accept-ok-${suffix}`;

		sentEmails = [];
		const res = await app.request(`/api/invitations/${row.token}/accept`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username,
				password: "Str0ngP@ssw0rd",
				full_name: "Bun Test Invite",
			}),
		});
		expect(res.status).toBe(201);
		const user = (await res.json()) as Record<string, unknown>;
		expect(Object.keys(user)).toEqual([
			"email",
			"username",
			"full_name",
			"id",
			"is_active",
			"role",
			"effective_role",
			"ldap_provider",
			"locale",
			"created_at",
		]);
		expect(user.email).toBe(email);
		expect(user.username).toBe(username);
		expect(user.role).toBe("standard");
		expect(user.effective_role).toBe("standard");
		expect(user.is_active).toBe(true);
		createdUserIds.push(user.id as number);

		const updated = await prisma.invitations.findUniqueOrThrow({
			where: { id: invitationId },
		});
		expect(updated.is_accepted).toBe(true);
		expect(updated.accepted_at).not.toBeNull();
		// See docs/bun-migration-findings.md #26: ported bug-for-bug from the
		// Python source — `user_id` is never actually populated on accept.
		expect(updated.user_id).toBeNull();

		expect(sentEmails.length).toBe(1);
		expect(sentEmails[0]?.to).toBe(email);
		expect(sentEmails[0]?.subject).toBe("Welcome to ThreatAtlas! 🚀");
	});

	test("400 when the invitation was already accepted", async () => {
		const email = emailFor("accept-twice");
		const { body } = await createInvitation(email);
		const row = await prisma.invitations.findUniqueOrThrow({
			where: { id: (body as { id: number }).id },
		});
		const username1 = `bun-test-invite-twice-a-${suffix}`;
		const first = await app.request(`/api/invitations/${row.token}/accept`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: username1, password: "Str0ngP@ssw0rd" }),
		});
		expect(first.status).toBe(201);
		createdUserIds.push(((await first.json()) as { id: number }).id);

		const second = await app.request(`/api/invitations/${row.token}/accept`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: `bun-test-invite-twice-b-${suffix}`,
				password: "Str0ngP@ssw0rd",
			}),
		});
		expect(second.status).toBe(400);
		expect(await second.json()).toEqual({
			detail: "Invitation already accepted",
		});
	});

	test("400 when the invitation has expired", async () => {
		const email = emailFor("accept-expired");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;
		await prisma.invitations.update({
			where: { id },
			data: { expires_at: new Date(Date.now() - 1000) },
		});
		const row = await prisma.invitations.findUniqueOrThrow({ where: { id } });

		const res = await app.request(`/api/invitations/${row.token}/accept`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: `bun-test-invite-expired-${suffix}`,
				password: "Str0ngP@ssw0rd",
			}),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ detail: "Invitation expired" });
	});

	test("400 when the chosen username is already taken", async () => {
		const email = emailFor("accept-usertaken");
		const { body } = await createInvitation(email);
		const row = await prisma.invitations.findUniqueOrThrow({
			where: { id: (body as { id: number }).id },
		});

		const res = await app.request(`/api/invitations/${row.token}/accept`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: `bun-test-invite-standard-${suffix}`,
				password: "Str0ngP@ssw0rd",
			}),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ detail: "Username already taken" });
	});

	test("404 for an unknown token", async () => {
		const res = await app.request(
			"/api/invitations/this-token-does-not-exist/accept",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					username: "whoever",
					password: "Str0ngP@ssw0rd",
				}),
			},
		);
		expect(res.status).toBe(404);
	});
});

describe("resend", () => {
	test("resends, attempts the reminder email, and returns the invitation", async () => {
		const email = emailFor("resend-1");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;

		sentEmails = [];
		const res = await authed(`/api/invitations/${id}/resend`, adminToken, {
			method: "POST",
		});
		expect(res.status).toBe(200);
		const invitation = (await res.json()) as { id: number; email: string };
		expect(invitation.id).toBe(id);
		expect(sentEmails.length).toBe(1);
		expect(sentEmails[0]?.to).toBe(email);
		expect(sentEmails[0]?.subject).toBe(
			"Reminder: Your ThreatAtlas Invitation",
		);
	});

	test("extends expiry when resending an expired invitation", async () => {
		const email = emailFor("resend-expired");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;
		await prisma.invitations.update({
			where: { id },
			data: { expires_at: new Date(Date.now() - 1000) },
		});

		const res = await authed(`/api/invitations/${id}/resend`, adminToken, {
			method: "POST",
		});
		expect(res.status).toBe(200);
		const invitation = (await res.json()) as { expires_at: string };
		expect(new Date(invitation.expires_at).getTime()).toBeGreaterThan(
			Date.now(),
		);
	});

	test("still returns 200 even when the email transport rejects (never fails the request in practice)", async () => {
		const email = emailFor("resend-email-fails");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;

		rejectNextSend = true;
		const res = await authed(`/api/invitations/${id}/resend`, adminToken, {
			method: "POST",
		});
		// See docs/bun-migration-findings.md #27: `EmailService` swallows every
		// exception internally and resolves to `false` instead of raising, so
		// `resend_invitation`'s `except Exception: raise HTTPException(500, ...)`
		// is dead code in the real Python source too — ported as-is.
		expect(res.status).toBe(200);
	});

	test("404 for an unknown invitation id", async () => {
		const res = await authed("/api/invitations/999999999/resend", adminToken, {
			method: "POST",
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Invitation not found" });
	});

	test("400 when the invitation was already accepted", async () => {
		const email = emailFor("resend-accepted");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;
		await prisma.invitations.update({
			where: { id },
			data: { is_accepted: true },
		});

		const res = await authed(`/api/invitations/${id}/resend`, adminToken, {
			method: "POST",
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "Cannot resend accepted invitation",
		});
	});
});

describe("revoke", () => {
	test("204 deletes a pending invitation", async () => {
		const email = emailFor("revoke-1");
		const { body } = await createInvitation(email);
		const id = (body as { id: number }).id;

		const res = await authed(`/api/invitations/${id}`, adminToken, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
		expect(await prisma.invitations.findUnique({ where: { id } })).toBeNull();
		createdInvitationIds.splice(createdInvitationIds.indexOf(id), 1);
	});

	test("404 for an unknown invitation id", async () => {
		const res = await authed("/api/invitations/999999999", adminToken, {
			method: "DELETE",
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Invitation not found" });
	});
});
