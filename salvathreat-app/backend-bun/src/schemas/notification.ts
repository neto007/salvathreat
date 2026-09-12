/** Port of `NotificationOut` in `backend/app/routers/notifications.py`. */

/** Row shape needed to serialize a `Notification` response — a Prisma `notifications` row. */
export interface NotificationRow {
	id: number;
	type: string;
	title: string;
	message: string;
	link: string | null;
	is_read: boolean;
	created_at: Date;
}

/** Field order matches `NotificationOut` declaration order exactly. */
export function serializeNotification(notification: NotificationRow) {
	return {
		id: notification.id,
		type: notification.type,
		title: notification.title,
		message: notification.message,
		link: notification.link,
		is_read: notification.is_read,
		created_at: notification.created_at.toISOString(),
	};
}
