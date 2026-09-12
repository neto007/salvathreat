/**
 * Port of `backend/app/schemas/oidc_provider.py`.
 *
 * Pydantic validates `OIDCProviderBase` in two phases: first the per-field
 * `Field(...)` constraints (min/max length), THEN the `@field_validator`s
 * (`name`, `issuer`) — an empty `issuer` reports `string_too_short`, never
 * reaching the custom "must be an http(s) URL" check; a too-long `issuer`
 * reports `string_too_long`; only a well-sized-but-malformed `issuer`
 * reaches the custom validator's `value_error`. `name` has no `Field`
 * length constraint at all (the regex itself bounds it to 1-63 chars), so
 * every violation on `name` is a `value_error`.
 *
 * Rather than fight zod's check-ordering to reproduce that two-phase
 * behavior inside one schema, this file mirrors it directly: a zod schema
 * for structural/length/required checks (handled generically by
 * `zodToFastApiDetail`), then `applyOidcValueValidators` for the
 * custom-validator phase, invoked only after the zod phase already passed —
 * exactly Pydantic's own order. Shapes captured live against the Python
 * backend (`admin@acme.com`/`Admin@1234`, 2026-09-11):
 *
 *   empty issuer:   {"type":"string_too_short","loc":["body","issuer"],"msg":"String should have at least 1 character","input":"","ctx":{"min_length":1}}
 *   bad protocol:   {"type":"value_error","loc":["body","issuer"],"msg":"Value error, issuer must be an http(s) URL","input":"ftp://x","ctx":{"error":{}}}
 *   bad name:       {"type":"value_error","loc":["body","name"],"msg":"Value error, name must be 1-63 chars, lowercase letters, digits, '-' or '_', and start with a letter or digit","input":"Bad Name!","ctx":{"error":{}}}
 */
import { z } from "zod";
import { HttpError } from "../errors";

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export const OIDCProviderCreateSchema = z.object({
	name: z.string(),
	display_name: z.string().min(1).max(128),
	issuer: z.string().min(1).max(512),
	metadata_url: z.string().max(1024).nullable().optional().default(null),
	client_id: z.string().min(1).max(256),
	client_secret: z.string().min(1).max(1024),
	scopes: z.string().max(256).optional().default("openid email profile"),
	is_enabled: z.boolean().optional().default(true),
});

export const OIDCProviderUpdateSchema = z.object({
	display_name: z.string().min(1).max(128).nullable().optional(),
	issuer: z.string().min(1).max(512).nullable().optional(),
	metadata_url: z.string().max(1024).nullable().optional(),
	client_id: z.string().min(1).max(256).nullable().optional(),
	client_secret: z.string().min(1).max(1024).nullable().optional(),
	scopes: z.string().max(256).nullable().optional(),
	is_enabled: z.boolean().nullable().optional(),
});

function validateName(v: string): string {
	const trimmed = v.trim().toLowerCase();
	if (!NAME_RE.test(trimmed)) {
		throw new Error(
			"name must be 1-63 chars, lowercase letters, digits, '-' or '_', and start with a letter or digit",
		);
	}
	return trimmed;
}

function validateIssuer(v: string): string {
	const trimmed = v.trim().replace(/\/+$/, "");
	if (!/^https?:\/\//.test(trimmed)) {
		throw new Error("issuer must be an http(s) URL");
	}
	return trimmed;
}

/** Field-order-preserving list so multiple simultaneous errors surface in Pydantic's own order. */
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

/** Runs after `OIDCProviderCreateSchema` — mutates and returns the same object with transformed `name`/`issuer`. */
export function applyOidcCreateValidators<T extends Record<string, unknown>>(
	data: T,
): T {
	runValueValidators(data, [
		["name", validateName],
		["issuer", validateIssuer],
	]);
	return data;
}

/** Runs after `OIDCProviderUpdateSchema` (no `name` field on update). */
export function applyOidcUpdateValidators<T extends Record<string, unknown>>(
	data: T,
): T {
	runValueValidators(data, [["issuer", validateIssuer]]);
	return data;
}

/** Row shape needed to serialize an `OIDCProviderRead` response — a Prisma `oidc_providers` row. */
export interface OidcProviderRow {
	id: number;
	name: string;
	display_name: string;
	issuer: string;
	metadata_url: string | null;
	client_id: string;
	scopes: string;
	is_enabled: boolean;
}

/** Field order matches `OIDCProviderRead` (= `OIDCProviderBase` then `id`) exactly. Never includes the secret. */
export function serializeOidcProvider(provider: OidcProviderRow) {
	return {
		name: provider.name,
		display_name: provider.display_name,
		issuer: provider.issuer,
		metadata_url: provider.metadata_url,
		client_id: provider.client_id,
		scopes: provider.scopes,
		is_enabled: provider.is_enabled,
		id: provider.id,
	};
}
