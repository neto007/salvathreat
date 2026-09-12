/**
 * `frameworks.py`, `threats.py` and `mitigations.py` gate their custom-resource
 * ownership bypass on `current_user.is_superuser` — a legacy boolean column
 * (`backend/app/models/user.py:21`) predating the `role`/`effective_role` RBAC
 * system, NOT on `effective_role == "admin"` like `auth/permissions.py`'s
 * `require_admin`/`require_standard_or_admin` do.
 *
 * `is_superuser` was backfilled once from the old superuser flag when RBAC
 * was introduced (`backend/alembic/versions/a1b2c3d4e5f6_add_rbac_and_invitations.py:34-35`:
 * `UPDATE users SET role = 'admin' WHERE is_superuser = true`) but the two
 * are never kept in sync afterwards — a user later promoted to `role='admin'`
 * (directly or via a group role) still has `is_superuser = false`. Confirmed
 * live: `admin@acme.com` (the bootstrap seed user) has `is_superuser = true`,
 * but nothing sets it for anyone promoted after the fact.
 *
 * Practical consequence, ported as-is (not "fixed" — see
 * docs/bun-migration-plan.md §4 rule 6, and the finding logged in
 * docs/bun-migration-findings.md): an admin-by-role-only user can pass
 * `require_standard_or_admin` and create custom frameworks/threats/mitigations,
 * but CANNOT edit/delete another user's custom ones, nor edit/delete standard
 * (non-custom) ones — those branches all check `is_superuser`, not
 * `effective_role`.
 *
 * `AuthUser` (the shared, request-scoped auth primitive in `auth/types.ts`)
 * deliberately does not carry `is_superuser` — it's specific to these three
 * legacy routers, not general-purpose like `role`/`effective_role`. Rather
 * than add a rarely-used field to the shared type (touching a file owned by
 * parallel work), this does one extra lookup by id, same DB the caller
 * already has a user row for.
 */
import { prisma } from "../database";

export async function isSuperuser(userId: number): Promise<boolean> {
	const user = await prisma.users.findUnique({
		where: { id: userId },
		select: { is_superuser: true },
	});
	return user?.is_superuser ?? false;
}
