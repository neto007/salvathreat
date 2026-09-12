/**
 * Port of `backend/tests/test_permissions.py`, case for case, same names.
 * Pure functions over `AuthUser`/`ProductForAccessCheck` — no DB, no HTTP,
 * same as the Python original (it builds real ORM rows in-memory; here we
 * build the plain objects the functions actually take).
 */
import { describe, expect, test } from "bun:test";
import type { ProductForAccessCheck } from "../../src/auth/permissions";
import {
	canAccessProduct,
	canEditProduct,
	canModifyResource,
	PermissionDenied,
	requireAdmin,
	requireProductAccess,
	requireProductEdit,
	requireResourceAccess,
	requireStandardOrAdmin,
} from "../../src/auth/permissions";
import type { AuthUser, Role } from "../../src/auth/types";

let nextId = 1;

function user(role: Role): AuthUser {
	return {
		id: nextId++,
		email: `u${nextId}@t.com`,
		username: `u${nextId}`,
		fullName: null,
		isActive: true,
		role,
		effectiveRole: role, // no group roles in these fixtures — same as the Python builder
		ldapProvider: null,
		createdAt: new Date(),
		locale: "en",
	};
}

function product(
	ownerId: number,
	isPublic = false,
	collaborators: ProductForAccessCheck["product_collaborators"] = [],
): ProductForAccessCheck {
	return {
		user_id: ownerId,
		is_public: isPublic,
		product_collaborators: collaborators,
	};
}

// ── require_admin ────────────────────────────────────────────────────────────

test("require_admin allows admin", () => {
	const admin = user("admin");
	expect(requireAdmin(admin)).toBe(admin);
});

describe("require_admin rejects non-admin", () => {
	for (const role of ["standard", "read_only"] as const) {
		test(role, () => {
			expect(() => requireAdmin(user(role))).toThrow(PermissionDenied);
		});
	}
});

// ── require_standard_or_admin ────────────────────────────────────────────────

describe("require_write allows writers", () => {
	for (const role of ["admin", "standard"] as const) {
		test(role, () => {
			const u = user(role);
			expect(requireStandardOrAdmin(u)).toBe(u);
		});
	}
});

test("require_write rejects read_only", () => {
	expect(() => requireStandardOrAdmin(user("read_only"))).toThrow(
		PermissionDenied,
	);
});

// ── can_modify_resource ───────────────────────────────────────────────────────

test("owner can modify own resource", () => {
	const u = user("standard");
	expect(canModifyResource(u, u.id)).toBe(true);
});

test("standard cannot modify others resource", () => {
	const u = user("standard");
	const other = user("standard");
	expect(canModifyResource(u, other.id)).toBe(false);
});

test("admin can modify any resource", () => {
	const admin = user("admin");
	const other = user("standard");
	expect(canModifyResource(admin, other.id)).toBe(true);
});

test("read_only cannot modify even own", () => {
	const u = user("read_only");
	expect(canModifyResource(u, u.id)).toBe(false);
});

test("require_resource_access raises for unauthorized", () => {
	const u = user("standard");
	const other = user("standard");
	expect(() => requireResourceAccess(u, other.id)).toThrow(PermissionDenied);
});

// ── can_access_product (view) ─────────────────────────────────────────────────

test("owner can access own product", () => {
	const owner = user("standard");
	expect(canAccessProduct(owner, product(owner.id))).toBe(true);
});

test("stranger cannot access private product", () => {
	const owner = user("standard");
	const stranger = user("standard");
	expect(canAccessProduct(stranger, product(owner.id, false))).toBe(false);
});

test("anyone can access public product", () => {
	const owner = user("standard");
	const stranger = user("read_only");
	expect(canAccessProduct(stranger, product(owner.id, true))).toBe(true);
});

test("admin can access any product", () => {
	const owner = user("standard");
	const admin = user("admin");
	expect(canAccessProduct(admin, product(owner.id, false))).toBe(true);
});

describe("collaborator of any role can access", () => {
	for (const role of ["viewer", "editor", "owner"] as const) {
		test(role, () => {
			const owner = user("standard");
			const collab = user("standard");
			const p = product(owner.id, false, [{ user_id: collab.id, role }]);
			expect(canAccessProduct(collab, p)).toBe(true);
		});
	}
});

// ── can_edit_product ──────────────────────────────────────────────────────────

test("owner can edit", () => {
	const owner = user("standard");
	expect(canEditProduct(owner, product(owner.id))).toBe(true);
});

test("read_only cannot edit even public", () => {
	const owner = user("standard");
	const ro = user("read_only");
	expect(canEditProduct(ro, product(owner.id, true))).toBe(false);
});

describe("collaborator edit matrix", () => {
	const cases: [role: "owner" | "editor" | "viewer", expected: boolean][] = [
		["owner", true],
		["editor", true],
		["viewer", false],
	];
	for (const [role, expected] of cases) {
		test(`${role} -> ${expected}`, () => {
			const owner = user("standard");
			const collab = user("standard");
			const p = product(owner.id, false, [{ user_id: collab.id, role }]);
			expect(canEditProduct(collab, p)).toBe(expected);
		});
	}
});

test("viewer collaborator can access but not edit (regression guard)", () => {
	const owner = user("standard");
	const viewer = user("standard");
	const p = product(owner.id, false, [{ user_id: viewer.id, role: "viewer" }]);
	expect(canAccessProduct(viewer, p)).toBe(true);
	expect(canEditProduct(viewer, p)).toBe(false);
});

// ── require_product_* wrappers ────────────────────────────────────────────────

test("require_product_access raises for stranger", () => {
	const owner = user("standard");
	const stranger = user("standard");
	expect(() =>
		requireProductAccess(stranger, product(owner.id, false)),
	).toThrow(PermissionDenied);
});

test("require_product_edit raises for viewer", () => {
	const owner = user("standard");
	const viewer = user("standard");
	const p = product(owner.id, false, [{ user_id: viewer.id, role: "viewer" }]);
	expect(() => requireProductEdit(viewer, p)).toThrow(PermissionDenied);
});

test("require_product_access ok for owner", () => {
	const owner = user("standard");
	const p = product(owner.id);
	expect(() => requireProductAccess(owner, p)).not.toThrow();
	expect(() => requireProductEdit(owner, p)).not.toThrow();
});
