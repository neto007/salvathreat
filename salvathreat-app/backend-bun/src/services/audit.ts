/**
 * Port of `backend/app/services/audit.py`.
 *
 * Best-effort audit logging: a logging failure must never cause a 500 for
 * the caller, so every error is swallowed. The Python version uses a nested
 * SAVEPOINT so a failure here doesn't roll back the caller's own pending
 * changes; Prisma has no direct SAVEPOINT primitive exposed for a single
 * insert like this outside `$transaction`, so this uses its own isolated
 * `create` call — a failure here throws nothing back to the caller either
 * way, which is the behavior that actually matters.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../database";

export async function logEvent(
  action: string,
  opts: {
    entityType?: string | null;
    entityName?: string | null;
    details?: Record<string, unknown> | null;
    productId?: number | null;
    diagramId?: number | null;
    userId?: number | null;
  } = {},
): Promise<void> {
  try {
    await prisma.audit_events.create({
      data: {
        action,
        entity_type: opts.entityType ?? null,
        entity_name: opts.entityName ?? null,
        details: (opts.details ?? undefined) as Prisma.InputJsonValue | undefined,
        product_id: opts.productId ?? null,
        diagram_id: opts.diagramId ?? null,
        user_id: opts.userId ?? null,
      },
    });
  } catch {
    // best-effort — never disrupt the caller
  }
}
