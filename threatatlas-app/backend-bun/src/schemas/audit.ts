/** Port of `AuditEventRead` in `backend/app/routers/audit.py`. */

/** Row shape needed to serialize an `AuditEvent` response — a Prisma `audit_events` row. */
export interface AuditEventRow {
	id: number;
	action: string;
	entity_type: string | null;
	entity_name: string | null;
	details: unknown;
	diagram_id: number | null;
	created_at: Date;
}

/**
 * Field order matches `AuditEventRead` declaration order exactly.
 * `details` may be overridden (the `/global` endpoint merges a
 * `product_name` key into it) — pass `detailsOverride` in that case.
 */
export function serializeAuditEvent(
	row: AuditEventRow,
	userName: string | null,
	userEmail: string | null,
	detailsOverride?: unknown,
) {
	return {
		id: row.id,
		action: row.action,
		entity_type: row.entity_type,
		entity_name: row.entity_name,
		details: detailsOverride !== undefined ? detailsOverride : row.details,
		diagram_id: row.diagram_id,
		user_name: userName,
		user_email: userEmail,
		created_at: row.created_at.toISOString(),
	};
}
