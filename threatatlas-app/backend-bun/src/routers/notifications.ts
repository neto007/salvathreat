/** Port of `backend/app/routers/notifications.py` — in-app notification endpoints. */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import { serializeNotification } from "../schemas/notification";

export const notificationsRouter = new Hono<AppEnv>();
notificationsRouter.use("*", requireAuth);

/** List the current user's notifications, newest first, up to 50. */
notificationsRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const notifications = await prisma.notifications.findMany({
		where: { user_id: user.id },
		orderBy: { created_at: "desc" },
		take: 50,
	});
	return c.json(notifications.map(serializeNotification));
});

/** Return the number of unread notifications for the current user. */
notificationsRouter.get("/unread-count", async (c) => {
	const user = getCurrentUser(c);
	const count = await prisma.notifications.count({
		where: { user_id: user.id, is_read: false },
	});
	return c.json({ count });
});

/** Mark a single notification as read. */
notificationsRouter.post("/:notificationId/read", async (c) => {
	const user = getCurrentUser(c);
	const notificationId = Number(c.req.param("notificationId"));

	const n = await prisma.notifications.findFirst({
		where: { id: notificationId, user_id: user.id },
	});
	if (!n) {
		throw new HttpError(404, "Notification not found");
	}
	await prisma.notifications.update({
		where: { id: n.id },
		data: { is_read: true },
	});
	return c.json({ ok: true });
});

/** Mark all of the current user's notifications as read. */
notificationsRouter.post("/read-all", async (c) => {
	const user = getCurrentUser(c);
	await prisma.notifications.updateMany({
		where: { user_id: user.id, is_read: false },
		data: { is_read: true },
	});
	return c.json({ ok: true });
});

/** Delete a single notification. */
notificationsRouter.delete("/:notificationId", async (c) => {
	const user = getCurrentUser(c);
	const notificationId = Number(c.req.param("notificationId"));

	const n = await prisma.notifications.findFirst({
		where: { id: notificationId, user_id: user.id },
	});
	if (!n) {
		throw new HttpError(404, "Notification not found");
	}
	await prisma.notifications.delete({ where: { id: n.id } });
	return c.body(null, 204);
});
