/**
 * Port of `backend/app/schemas/user.py`. Password strength rule ported
 * verbatim from `_validate_password`.
 */
import type { Context } from "hono";
import type { ZodError, ZodIssue, ZodType } from "zod";
import { z } from "zod";
import type { AuthUser } from "../auth/types";
import { HttpError, zodToFastApiDetail } from "../errors";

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

/** Port of `schemas/user.py::UserCreateByAdmin`. */
export const UserCreateByAdminSchema = z.object({
	email: z.string().email(),
	username: z.string(),
	full_name: z.string().nullable().optional(),
	password: PasswordSchema,
	role: RoleSchema.default("standard"),
});

/** UI/AI response language. Bun-only, not present in the Python schema this file otherwise ports. */
export const LocaleSchema = z.enum(["en", "pt"]);

/** Port of `schemas/user.py::UserUpdate` — self-service profile update, plus `locale` (Bun-only). */
export const UserUpdateSchema = z.object({
	email: z.string().email().nullable().optional(),
	full_name: z.string().nullable().optional(),
	password: PasswordSchema.nullable().optional(),
	locale: LocaleSchema.optional(),
});

/** Port of `schemas/user.py::AdminUserUpdate` — admin updating any user. */
export const AdminUserUpdateSchema = z.object({
	email: z.string().email().nullable().optional(),
	username: z.string().nullable().optional(),
	full_name: z.string().nullable().optional(),
	password: PasswordSchema.nullable().optional(),
	role: RoleSchema.nullable().optional(),
	is_active: z.boolean().nullable().optional(),
});

/** Port of `schemas/user.py::PasswordChange`. */
export const PasswordChangeSchema = z.object({
	current_password: z.string(),
	new_password: PasswordSchema,
});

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
		locale: user.locale,
		created_at: user.createdAt.toISOString(),
	};
}

/**
 * Fields validated by a Pydantic custom `@field_validator` that raises on
 * the FIRST failing rule (`_validate_password`) — so Python ever reports
 * exactly one error for these, while `PasswordSchema` above chains
 * independent `.refine()`s that each report separately. Collapsed back down
 * to one issue below so the 422 shape matches.
 */
const CUSTOM_VALIDATOR_FIELDS = new Set(["password", "new_password"]);

function formatLiteralOptions(values: readonly unknown[]): string {
	const quoted = values.map((v) => `'${v}'`);
	if (quoted.length <= 1) return quoted.join("");
	return `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
}

/**
 * `validate.ts`'s `parseJsonBody(WithRaw)` reproduce FastAPI's two dominant
 * 422 shapes exactly (missing key, wrong primitive type at a leaf) and
 * intentionally leave the rest to be "mapped endpoint-by-endpoint as each
 * schema is ported" (see `errors.ts`'s doc comment) rather than guessed.
 * This wraps — never duplicates — that same `zodToFastApiDetail` mapping to
 * add the two extra shapes the `users`/`collaborators` routers actually
 * exercise, both captured live from the Python backend on
 * `admin@acme.com`/`Admin@1234` (2026-09-11):
 *
 *   - a `Literal[...]` mismatch (`role` / collaborator `role`):
 *     `{"type":"literal_error","loc":[...],"msg":"Input should be 'admin', 'standard' or 'read_only'","input":"superadmin","ctx":{"expected":"'admin', 'standard' or 'read_only'"}}`
 *   - a custom `@field_validator` raising `ValueError` (password strength):
 *     `{"type":"value_error","loc":[...],"msg":"Value error, Password must be at least 8 characters...","input":"weak","ctx":{"error":{}}}`
 *
 * Kept local to this module (rather than extended in the shared
 * `errors.ts`) to avoid touching a file other in-flight router ports also
 * depend on.
 */
export async function parsePydanticJsonBody<T extends ZodType>(
	c: Context,
	schema: T,
): Promise<{ data: z.infer<T>; raw: unknown }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		raw = undefined;
	}
	const result = schema.safeParse(raw);
	if (result.success) return { data: result.data, raw };

	const seenValuePaths = new Set<string>();
	const issues = result.error.issues.filter((issue) => {
		const field = String(issue.path.at(-1));
		if (CUSTOM_VALIDATOR_FIELDS.has(field) && issue.code !== "invalid_type") {
			const key = issue.path.join(".");
			if (seenValuePaths.has(key)) return false;
			seenValuePaths.add(key);
		}
		return true;
	});

	const detail = zodToFastApiDetail({ issues } as ZodError, raw, "body").map(
		(entry, i) => {
			const issue = issues[i] as ZodIssue & { values?: unknown[] };
			const field = String(issue.path.at(-1));

			if (CUSTOM_VALIDATOR_FIELDS.has(field) && issue.code !== "invalid_type") {
				return {
					type: "value_error",
					loc: entry.loc,
					msg: `Value error, ${entry.msg}`,
					input: entry.input,
					ctx: { error: {} },
				};
			}

			if (issue.code === "invalid_value" && Array.isArray(issue.values)) {
				const expected = formatLiteralOptions(issue.values);
				return {
					type: "literal_error",
					loc: entry.loc,
					msg: `Input should be ${expected}`,
					input: entry.input,
					ctx: { expected },
				};
			}

			return entry;
		},
	);

	throw new HttpError(422, detail);
}
