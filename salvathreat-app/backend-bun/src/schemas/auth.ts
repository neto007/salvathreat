/** Port of `backend/app/schemas/auth.py` (subset needed for local login — Fase 1). */
import { z } from "zod";

/** Port of `schemas/auth.py::OIDCProviderInfo` — public login-page listing shape. */
export const OIDCProviderInfoSchema = z.object({
	name: z.string(),
	display_name: z.string(),
	login_url: z.string(),
});
export type OIDCProviderInfo = z.infer<typeof OIDCProviderInfoSchema>;

export const LoginRequestSchema = z.object({
	email: z.string().email(),
	password: z.string(),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const TokenSchema = z.object({
	access_token: z.string(),
	token_type: z.string(),
});
export type Token = z.infer<typeof TokenSchema>;

/** Port of `schemas/auth.py::LDAPLoginRequest`, including its `strip_username` validator. */
export const LDAPLoginRequestSchema = z.object({
	username: z
		.string()
		.min(1)
		.max(256)
		.transform((v) => v.trim())
		.refine((v) => v.length > 0, "username must not be blank"),
	password: z.string().min(1).max(1024),
});

/**
 * Bun-only addition (MFA/TOTP) — no Python equivalent to port. `POST /login`
 * returns this shape instead of a `Token` when the account has MFA enabled;
 * the frontend then completes `POST /auth/mfa/verify` with the challenge.
 */
export const MfaChallengeSchema = z.object({
	mfa_required: z.literal(true),
	mfa_challenge: z.string(),
});
export type MfaChallenge = z.infer<typeof MfaChallengeSchema>;

export const MfaConfirmRequestSchema = z.object({
	code: z.string().min(1),
});

export const MfaVerifyRequestSchema = z.object({
	mfa_challenge: z.string().min(1),
	code: z.string().min(1),
});

/** Either `password` (the ordinary path) or `code` (TOTP/recovery) must prove account ownership — never neither. */
export const MfaDisableRequestSchema = z
	.object({
		password: z.string().optional(),
		code: z.string().optional(),
	})
	.refine((v) => !!v.password || !!v.code, {
		message: "password or code is required",
	});
