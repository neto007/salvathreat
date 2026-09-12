/**
 * Port of `backend/app/schemas/ldap_provider.py`.
 *
 * Same two-phase Pydantic validation as `schemas/oidc-provider.ts`: `Field`
 * length constraints first (generic `zodToFastApiDetail` 422 shapes), then
 * `@field_validator`s (`name`, `host`/`bind_dn`/`user_base_dn`/
 * `display_name` strip-and-require-non-blank, `user_filter` placeholder
 * check, the three `*_attribute` regex checks) via
 * `applyLdapCreateValidators`/`applyLdapUpdateValidators`, run only after
 * the zod phase already passed. Shapes captured live against the Python
 * backend (`admin@acme.com`/`Admin@1234`, 2026-09-11):
 *
 *   bad user_filter:  {"type":"value_error","loc":["body","user_filter"],"msg":"Value error, user_filter must contain exactly one {username} placeholder","input":"no placeholder","ctx":{"error":{}}}
 *   bad attribute:    {"type":"value_error","loc":["body","username_attribute"],"msg":"Value error, invalid LDAP attribute name","input":"1bad!","ctx":{"error":{}}}
 *   port out of range low:  {"type":"greater_than_equal","loc":["body","port"],"msg":"Input should be greater than or equal to 1","input":0,"ctx":{"ge":1}}
 *   port out of range high: {"type":"less_than_equal","loc":["body","port"],"msg":"Input should be less than or equal to 65535","input":70000,"ctx":{"le":65535}}
 *   bad encryption literal:  {"type":"literal_error","loc":["body","encryption"],"msg":"Input should be 'plain', 'start_tls' or 'simple_tls'","input":"bogus","ctx":{"expected":"'plain', 'start_tls' or 'simple_tls'"}}
 */
import { z } from "zod";
import { HttpError } from "../errors";

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const ATTRIBUTE_RE = /^[A-Za-z][A-Za-z0-9;-]{0,127}$/;

export const EncryptionSchema = z.enum(["plain", "start_tls", "simple_tls"]);

export const LDAPProviderCreateSchema = z.object({
	name: z.string(),
	display_name: z.string().min(1).max(128),
	host: z.string().min(1).max(255),
	port: z.number().int().min(1).max(65535).optional().default(636),
	// `.pipe()` restores the "missing" 422 shape for the required-with-default
	// case the same way `schemas/group.ts::GroupCreateSchema.role` does —
	// N/A here since `encryption` has a default and is never required, but a
	// present-and-invalid value still needs the enum membership check.
	encryption: EncryptionSchema.optional().default("simple_tls"),
	verify_cert: z.boolean().optional().default(true),
	bind_dn: z.string().min(1).max(1024),
	user_base_dn: z.string().min(1).max(1024),
	bind_password: z.string().min(1).max(2048),
	user_filter: z
		.string()
		.min(3)
		.max(1024)
		.optional()
		.default("(uid={username})"),
	username_attribute: z.string().min(1).max(128).optional().default("uid"),
	email_attribute: z.string().min(1).max(128).optional().default("mail"),
	display_name_attribute: z.string().min(1).max(128).optional().default("cn"),
	active_directory: z.boolean().optional().default(false),
	auto_create_users: z.boolean().optional().default(true),
	is_enabled: z.boolean().optional().default(true),
});

export const LDAPProviderUpdateSchema = z.object({
	display_name: z.string().min(1).max(128).nullable().optional(),
	host: z.string().min(1).max(255).nullable().optional(),
	port: z.number().int().min(1).max(65535).nullable().optional(),
	encryption: EncryptionSchema.nullable().optional(),
	verify_cert: z.boolean().nullable().optional(),
	bind_dn: z.string().min(1).max(1024).nullable().optional(),
	bind_password: z.string().min(1).max(2048).nullable().optional(),
	user_base_dn: z.string().min(1).max(1024).nullable().optional(),
	user_filter: z.string().min(3).max(1024).nullable().optional(),
	username_attribute: z.string().min(1).max(128).nullable().optional(),
	email_attribute: z.string().min(1).max(128).nullable().optional(),
	display_name_attribute: z.string().min(1).max(128).nullable().optional(),
	active_directory: z.boolean().nullable().optional(),
	auto_create_users: z.boolean().nullable().optional(),
	is_enabled: z.boolean().nullable().optional(),
});

function validateName(v: string): string {
	const trimmed = v.trim().toLowerCase();
	if (!NAME_RE.test(trimmed)) {
		throw new Error(
			"name must be lowercase letters, digits, '-' or '_', and start with a letter or digit",
		);
	}
	return trimmed;
}

function stripRequired(v: string): string {
	const trimmed = v.trim();
	if (trimmed.length === 0) throw new Error("value must not be blank");
	return trimmed;
}

function validateFilter(v: string): string {
	const trimmed = v.trim();
	const occurrences = trimmed.split("{username}").length - 1;
	if (occurrences !== 1) {
		throw new Error(
			"user_filter must contain exactly one {username} placeholder",
		);
	}
	return trimmed;
}

function validateAttribute(v: string): string {
	const trimmed = v.trim();
	if (!ATTRIBUTE_RE.test(trimmed)) {
		throw new Error("invalid LDAP attribute name");
	}
	return trimmed;
}

const STRIP_REQUIRED_FIELDS = [
	"host",
	"bind_dn",
	"user_base_dn",
	"display_name",
] as const;
const ATTRIBUTE_FIELDS = [
	"username_attribute",
	"email_attribute",
	"display_name_attribute",
] as const;

function runValueValidators(
	data: Record<string, unknown>,
	checks: readonly [field: string, validate: (v: string) => string][],
): void {
	const errors: unknown[] = [];
	for (const [field, validate] of checks) {
		const value = data[field];
		if (value === undefined || value === null) continue;
		try {
			data[field] = validate(value as string);
		} catch (err) {
			errors.push({
				type: "value_error",
				loc: ["body", field],
				msg: `Value error, ${(err as Error).message}`,
				input: value,
				ctx: { error: {} },
			});
		}
	}
	if (errors.length > 0) throw new HttpError(422, errors);
}

function buildChecks(
	includeName: boolean,
): [field: string, validate: (v: string) => string][] {
	const checks: [string, (v: string) => string][] = [];
	if (includeName) checks.push(["name", validateName]);
	for (const field of STRIP_REQUIRED_FIELDS)
		checks.push([field, stripRequired]);
	checks.push(["user_filter", validateFilter]);
	for (const field of ATTRIBUTE_FIELDS) checks.push([field, validateAttribute]);
	return checks;
}

/** Runs after `LDAPProviderCreateSchema`. */
export function applyLdapCreateValidators<T extends Record<string, unknown>>(
	data: T,
): T {
	runValueValidators(data, buildChecks(true));
	return data;
}

/** Runs after `LDAPProviderUpdateSchema` (no `name` field on update). */
export function applyLdapUpdateValidators<T extends Record<string, unknown>>(
	data: T,
): T {
	runValueValidators(data, buildChecks(false));
	return data;
}

/** Row shape needed to serialize an `LDAPProviderRead` response — a Prisma `ldap_providers` row. */
export interface LdapProviderRow {
	id: number;
	name: string;
	display_name: string;
	host: string;
	port: number;
	encryption: string;
	verify_cert: boolean;
	bind_dn: string;
	user_base_dn: string;
	user_filter: string;
	username_attribute: string;
	email_attribute: string;
	display_name_attribute: string;
	active_directory: boolean;
	auto_create_users: boolean;
	is_enabled: boolean;
}

/** Field order matches `LDAPProviderRead` (= `LDAPProviderBase` then `id`) exactly. Never includes the bind password. */
export function serializeLdapProvider(provider: LdapProviderRow) {
	return {
		name: provider.name,
		display_name: provider.display_name,
		host: provider.host,
		port: provider.port,
		encryption: provider.encryption,
		verify_cert: provider.verify_cert,
		bind_dn: provider.bind_dn,
		user_base_dn: provider.user_base_dn,
		user_filter: provider.user_filter,
		username_attribute: provider.username_attribute,
		email_attribute: provider.email_attribute,
		display_name_attribute: provider.display_name_attribute,
		active_directory: provider.active_directory,
		auto_create_users: provider.auto_create_users,
		is_enabled: provider.is_enabled,
		id: provider.id,
	};
}

/** `LDAPConnectionTest` response shape. */
export function serializeLdapConnectionTest(success: boolean, message: string) {
	return { success, message };
}
