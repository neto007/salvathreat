/**
 * Contract tests for `backend/app/routers/notifications.py`'s port
 * (`src/routers/notifications.ts`). Real HTTP requests against a throwaway
 * Hono app + the shared Postgres DB. There is no create-notification
 * endpoint (that's `services/notifications.ts`'s job), so fixture rows are
 * inserted directly via Prisma, tagged `bun-test-`, and always scoped to
 * the current user (admin, id=1) and cleaned up in `afterAll`.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { notificationsRouter } from "../../src/routers/notifications";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/notifications", notificationsRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";
const ADMIN_ID = 1;

async function login() {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

let token: string;
const createdIds: number[] = [];

async function makeNotification(overrides: Partial<{ is_read: boolean }> = {}) {
	const { prisma } = await import("../../src/database");
	const row = await prisma.notifications.create({
		data: {
			user_id: ADMIN_ID,
			type: "bun-test-type",
			title: "bun-test notification",
			message: "bun-test message",
			link: "/products/1",
			is_read: overrides.is_read ?? false,
		},
	});
	createdIds.push(row.id);
	return row;
}

describe("notifications router (shared DB — cleans up after itself)", () => {
	test("login as admin", async () => {
		token = await login();
		expect(token).toBeTruthy();
	});

	test("missing bearer -> 401", async () => {
		const res = await app.request("/api/notifications");
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ detail: "Not authenticated" });
	});

	test("list -> shape matches Python contract, scoped to current user, newest first", async () => {
		const first = await makeNotification();
		await new Promise((r) => setTimeout(r, 5));
		const second = await makeNotification();

		const res = await app.request("/api/notifications", {
			headers: { authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>[];
		expect(Object.keys(body[0]!)).toEqual([
			"id",
			"type",
			"title",
			"message",
			"link",
			"is_read",
			"created_at",
		]);

		const mine = body.filter((n) => createdIds.includes(n.id as number));
		expect(mine.map((n) => n.id)).toEqual([second.id, first.id]); // newest first
	});

	test("unread-count reflects only unread rows", async () => {
		const before = (await (
			await app.request("/api/notifications/unread-count", {
				headers: { authorization: `Bearer ${token}` },
			})
		).json()) as { count: number };

		const unread = await makeNotification({ is_read: false });

		const after = (await (
			await app.request("/api/notifications/unread-count", {
				headers: { authorization: `Bearer ${token}` },
			})
		).json()) as { count: number };
		expect(after.count).toBe(before.count + 1);

		const markRes = await app.request(`/api/notifications/${unread.id}/read`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(markRes.status).toBe(200);
		expect(await markRes.json()).toEqual({ ok: true });

		const afterRead = (await (
			await app.request("/api/notifications/unread-count", {
				headers: { authorization: `Bearer ${token}` },
			})
		).json()) as { count: number };
		expect(afterRead.count).toBe(before.count);
	});

	test("mark unknown notification read -> 404", async () => {
		const res = await app.request("/api/notifications/999999999/read", {
			method: "POST",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Notification not found" });
	});

	test("read-all marks every unread notification for the current user", async () => {
		await makeNotification({ is_read: false });
		await makeNotification({ is_read: false });

		const res = await app.request("/api/notifications/read-all", {
			method: "POST",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });

		const after = (await (
			await app.request("/api/notifications/unread-count", {
				headers: { authorization: `Bearer ${token}` },
			})
		).json()) as { count: number };
		expect(after.count).toBe(0);
	});

	test("delete -> 204, then delete again -> 404", async () => {
		const n = await makeNotification();
		const del = await app.request(`/api/notifications/${n.id}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(del.status).toBe(204);

		const delAgain = await app.request(`/api/notifications/${n.id}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(delAgain.status).toBe(404);
		createdIds.splice(createdIds.indexOf(n.id), 1);
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	if (createdIds.length > 0) {
		await prisma.notifications.deleteMany({
			where: { id: { in: createdIds } },
		});
	}
	await prisma.$disconnect();
});
