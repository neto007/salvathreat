/**
 * Port of `backend/app/schemas/user.py` (subset needed for Fase 1: auth +
 * users). Password strength rule ported verbatim from `_validate_password`.
 */
import { z } from "zod";
import type { AuthUser } from "../auth/types";

const PASSWORD_RULES =
	"Password must be at least 8 characters and include an uppercase letter, " +
	"a lowercase letter, a number, and a special character.";

export const PasswordSchema = z
	.string()
	.min(8, PASSWORD_RULES)
	.refine((v) => /[A-Z]/.test(v), PASSWORD_RULES)
	.refine((v) => /[a-z]/.test(v), PASSWORD_RULES)
	.refine((v) => /\d/.test(v), PASSWORD_RULES)
	.refine((v) => /[^A-Za-z0-9]/.test(v), PASSWORD_RULES);

export const UserCreateSchema = z.object({
	email: z.string().email(),
	username: z.string(),
	full_name: z.string().nullable().optional(),
	password: PasswordSchema,
});

export const RoleSchema = z.enum(["admin", "standard", "read_only"]);

/** Response shape for `User` — matches `schemas/user.py::User` field-for-field. */
export function serializeUser(user: AuthUser) {
	return {
		email: user.email,
		username: user.username,
		full_name: user.fullName,
		id: user.id,
		is_active: user.isActive,
		role: user.role,
		effective_role: user.effectiveRole,
		ldap_provider: user.ldapProvider,
		created_at: user.createdAt.toISOString(),
	};
}
