/** Port of `backend/app/schemas/auth.py` (subset needed for local login — Fase 1). */
import { z } from "zod";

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
