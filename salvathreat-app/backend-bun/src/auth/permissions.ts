/**
 * Port of `backend/app/auth/permissions.py`. Role-Based Access Control.
 *
 * Function names, parameter order, and branch order are kept identical to
 * the Python source (see docs/bun-migration-plan.md §4 rule 2) so the two
 * can be diffed side by side. `test_permissions.py`'s truth table is ported
 * verbatim in `tests/unit/permissions.test.ts`.
 */
import { HttpError } from "../errors";
import type { AuthUser } from "./types";

export class PermissionDenied extends HttpError {
	constructor(detail: string = "Permission denied") {
		super(403, detail);
	}
}

/** Require the user to have admin role. Returns the user, or throws PermissionDenied. */
export function requireAdmin(user: AuthUser): AuthUser {
	if (user.effectiveRole !== "admin") {
		throw new PermissionDenied("Admin role required for this action");
	}
	return user;
}

/** Require the user to have write access (standard or admin role). */
export function requireStandardOrAdmin(user: AuthUser): AuthUser {
	if (user.effectiveRole === "read_only") {
		throw new PermissionDenied("Write access required for this action");
	}
	return user;
}

/**
 * Admin users can modify any resource. Standard users can only modify their
 * own resources. Read-only users cannot modify any resources.
 */
export function canModifyResource(
	user: AuthUser,
	resourceOwnerId: number,
): boolean {
	if (user.effectiveRole === "read_only") return false;
	if (user.effectiveRole === "admin") return true;
	return resourceOwnerId === user.id;
}

export function requireResourceAccess(
	user: AuthUser,
	resourceOwnerId: number,
): AuthUser {
	if (!canModifyResource(user, resourceOwnerId)) {
		throw new PermissionDenied("Not authorized to modify this resource");
	}
	return user;
}

/** Minimal product shape permission checks need — a Prisma `products` row with its collaborators loaded. */
export interface ProductForAccessCheck {
	user_id: number;
	is_public: boolean;
	product_collaborators: { user_id: number; role: string }[];
}

/** Check if user can access a product (view or edit). */
export function canAccessProduct(
	user: AuthUser,
	product: ProductForAccessCheck,
): boolean {
	// Admins can access all products
	if (user.effectiveRole === "admin") return true;

	// Public products accessible to all authenticated users
	if (product.is_public) return true;

	// Product owner can access
	if (product.user_id === user.id) return true;

	// Collaborators can access
	for (const collab of product.product_collaborators) {
		if (collab.user_id === user.id) return true;
	}

	return false;
}

export function requireProductAccess(
	user: AuthUser,
	product: ProductForAccessCheck,
): void {
	if (!canAccessProduct(user, product)) {
		throw new PermissionDenied("Not authorized to access this resource");
	}
}

/** Check if user can edit a product. */
export function canEditProduct(
	user: AuthUser,
	product: ProductForAccessCheck,
): boolean {
	// Read-only users cannot edit
	if (user.effectiveRole === "read_only") return false;

	// Admins can edit all products
	if (user.effectiveRole === "admin") return true;

	// Product owner can edit
	if (product.user_id === user.id) return true;

	// Collaborators with owner or editor role can edit
	for (const collab of product.product_collaborators) {
		if (
			collab.user_id === user.id &&
			(collab.role === "owner" || collab.role === "editor")
		) {
			return true;
		}
	}

	return false;
}

export function requireProductEdit(
	user: AuthUser,
	product: ProductForAccessCheck,
): void {
	if (!canEditProduct(user, product)) {
		throw new PermissionDenied("Not authorized to modify this resource");
	}
}
