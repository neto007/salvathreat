/**
 * Port of `backend/app/services/notification_service.py`.
 * Best-effort in-app notifications — never raises.
 */
import { prisma } from "../database";

export async function createNotification(
  userId: number,
  type: string,
  title: string,
  message: string,
  link: string | null = null,
): Promise<void> {
  try {
    await prisma.notifications.create({
      data: { user_id: userId, type, title, message, link },
    });
  } catch {
    // best-effort
  }
}

interface ProductForNotify {
  id: number;
  name: string;
  user_id: number;
}

export async function notifyThreatAdded(
  threatName: string,
  diagramName: string,
  product: ProductForNotify,
  excludingUserId?: number | null,
): Promise<void> {
  try {
    const recipientIds = new Set<number>();

    if (product.user_id && product.user_id !== excludingUserId) {
      recipientIds.add(product.user_id);
    }

    const collaborators = await prisma.product_collaborators.findMany({
      where: { product_id: product.id, role: { in: ["editor", "owner"] } },
    });
    for (const collab of collaborators) {
      if (collab.user_id !== excludingUserId) recipientIds.add(collab.user_id);
    }

    const title = `New threat added to ${diagramName}`;
    const message = `New threat '${threatName}' added to ${diagramName} in ${product.name}`;
    const link = `/products/${product.id}`;

    for (const uid of recipientIds) {
      await createNotification(uid, "threat_added", title, message, link);
    }
  } catch {
    // best-effort
  }
}

export async function notifyApprovalNeeded(
  threatName: string,
  productName: string,
  _diagramName: string,
  approverId: number,
  link: string,
): Promise<void> {
  try {
    const title = "Risk acceptance pending your review";
    const message = `Risk acceptance pending your review: '${threatName}' in ${productName}`;
    await createNotification(approverId, "approval_needed", title, message, link);
  } catch {
    // best-effort
  }
}

export async function notifyApprovalDecided(
  decidedByName: string,
  status: string,
  threatName: string,
  accepterId: number,
  link: string,
): Promise<void> {
  try {
    const verb = status === "approved" ? "approved" : "rejected";
    const title = `Your risk acceptance was ${verb}`;
    const message = `Your risk acceptance for '${threatName}' was ${verb} by ${decidedByName}`;
    await createNotification(accepterId, "approval_decided", title, message, link);
  } catch {
    // best-effort
  }
}

export async function notifyInvitation(productName: string, inviteeId: number, link: string): Promise<void> {
  try {
    const title = `You were invited to collaborate on ${productName}`;
    const message = `You were invited to collaborate on ${productName}`;
    await createNotification(inviteeId, "invitation", title, message, link);
  } catch {
    // best-effort
  }
}
