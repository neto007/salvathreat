/** Port of `backend/app/routers/approvals.py` — lets designated approvers review accepted threats. */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import type { AppEnv } from "../hono-env";
import { serializeApprovalItem } from "../schemas/approval";

export const approvalsRouter = new Hono<AppEnv>();
approvalsRouter.use("*", requireAuth);

/** Look up the user who accepted a threat via the audit log. */
async function getAcceptedByName(diagramThreatId: number): Promise<string> {
	try {
		const events = await prisma.audit_events.findMany({
			where: { action: "threat_accepted" },
			orderBy: { created_at: "desc" },
			take: 200,
		});
		for (const event of events) {
			const details = (event.details as Record<string, unknown> | null) ?? {};
			if (String(details.diagram_threat_id ?? "") === String(diagramThreatId)) {
				if (event.user_id) {
					const user = await prisma.users.findUnique({
						where: { id: event.user_id },
					});
					if (user) {
						return user.full_name || user.email;
					}
				}
			}
		}
	} catch {
		// swallow — falls through to "Unknown", same as the Python `except Exception: pass`
	}
	return "Unknown";
}

/** Return all DiagramThreats where the current user is the assigned approver and the threat is accepted. */
approvalsRouter.get("/my", async (c) => {
	const user = getCurrentUser(c);

	const threats = await prisma.diagram_threats.findMany({
		where: { acceptance_approver_id: user.id, status: "accepted" },
		orderBy: { accepted_at: "desc" },
		include: {
			threats: true,
			diagrams: { include: { products: true } },
		},
	});

	const result = [];
	for (const dt of threats) {
		const acceptedByName = await getAcceptedByName(dt.id);
		result.push(serializeApprovalItem(dt, acceptedByName));
	}
	return c.json(result);
});

/** Return count of pending (not yet reviewed) approvals for the current user. */
approvalsRouter.get("/my/count", async (c) => {
	const user = getCurrentUser(c);
	const count = await prisma.diagram_threats.count({
		where: {
			acceptance_approver_id: user.id,
			status: "accepted",
			acceptance_review_status: null,
		},
	});
	return c.json({ count });
});
