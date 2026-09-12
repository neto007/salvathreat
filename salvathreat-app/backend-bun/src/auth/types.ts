/**
 * Port of the `User.effective_role` property in `backend/app/models/user.py`
 * and the shapes `auth/permissions.py` operates on.
 *
 * `AuthUser` is the resolved, request-scoped user: the raw `users` row plus
 * its `effectiveRole` (already computed), so downstream code never has to
 * re-fetch groups to answer a permission question — same shape the Python
 * `User` SQLAlchemy instance provides via its `@property`.
 */
import type { userrole } from "@prisma/client";

export type Role = userrole; // 'admin' | 'standard' | 'read_only'

export interface AuthUser {
	id: number;
	email: string;
	username: string;
	fullName: string | null;
	isActive: boolean;
	role: Role;
	effectiveRole: Role;
	ldapProvider: string | null;
	createdAt: Date;
	/** UI/AI response language ("en", "pt"). Bun-only field, not a Python port. */
	locale: string;
}

const ROLE_PRECEDENCE: Record<Role, number> = {
	read_only: 0,
	standard: 1,
	admin: 2,
};

/** Most permissive role between the user's direct role and any group roles. */
export function computeEffectiveRole(role: Role, groupRoles: Role[]): Role {
	return [role, ...groupRoles].reduce((best, r) =>
		ROLE_PRECEDENCE[r] > ROLE_PRECEDENCE[best] ? r : best,
	);
}
