/**
 * Application settings loaded from environment variables.
 *
 * Port of `backend/app/config.py`. Field names, defaults, and env var names
 * are kept identical on purpose: both backends must be startable against the
 * exact same `.env` / docker-compose environment during the parity period
 * (see docs/bun-migration-plan.md §4 rule 2 — "linha por linha").
 *
 * `app/config.py` uses pydantic-settings with `case_sensitive=False`, so env
 * vars are matched case-insensitively against the snake_case field names.
 * Here the canonical form is the UPPER_SNAKE_CASE env var name, which is what
 * docker-compose.yml and .env.example already use.
 */
import { z } from "zod";

const boolFromEnv = z
	.union([
		z.literal("true"),
		z.literal("True"),
		z.literal("1"),
		z.literal("false"),
		z.literal("False"),
		z.literal("0"),
	])
	.transform((v) => v === "true" || v === "True" || v === "1");

/**
 * CORS_ORIGINS ships as a JSON array string, e.g.
 * `["http://localhost:3001","http://localhost:5173"]` — see docker-compose.yml.
 */
const jsonStringArray = z.string().transform((raw, ctx) => {
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
			throw new Error("not a string array");
		}
		return parsed as string[];
	} catch {
		ctx.addIssue({
			code: "custom",
			message: `CORS_ORIGINS is not a valid JSON string array: ${raw}`,
		});
		return z.NEVER;
	}
});

const EnvSchema = z.object({
	// Database
	DATABASE_URL: z
		.string()
		.default(
			"postgresql://salvathreat:salvathreat_dev@localhost:5432/salvathreat",
		),

	// API
	API_TITLE: z.string().default("SalvaThreat API"),
	API_VERSION: z.string().default("1.0.0"),
	DEBUG: boolFromEnv.default(true),

	// Security
	SECRET_KEY: z.string().default("your-secret-key-here-change-in-production"),

	// JWT Authentication
	ALGORITHM: z.string().default("HS256"),
	ACCESS_TOKEN_EXPIRE_MINUTES: z.coerce.number().int().default(360),

	// CORS
	CORS_ORIGINS: jsonStringArray.default([
		"http://localhost:5173",
		"http://localhost:3000",
	]),

	// Email
	SMTP_HOST: z.string().default("smtp.gmail.com"),
	SMTP_PORT: z.coerce.number().int().default(587),
	SMTP_USERNAME: z.string().default(""),
	SMTP_PASSWORD: z.string().default(""),
	SMTP_FROM_EMAIL: z.string().default("noreply@salvathreat.com"),
	SMTP_FROM_NAME: z.string().default("SalvaThreat"),
	SMTP_TLS: boolFromEnv.default(true),

	// Invitations
	INVITATION_EXPIRE_HOURS: z.coerce.number().int().default(168),
	FRONTEND_URL: z.string().default("http://localhost:5173"),

	// Redis (optional — system works without it)
	REDIS_URL: z.string().default("redis://localhost:6379/0"),

	// MCP OAuth — absolute public origin of this backend.
	BACKEND_BASE_URL: z.string().default("http://localhost:8000"),

	// AI provider TLS — corporate proxy CA bundle, when set.
	AI_CA_BUNDLE_PATH: z.string().default(""),
});

const parsed = EnvSchema.safeParse(Bun.env);
if (!parsed.success) {
	console.error(
		"Invalid environment configuration:",
		parsed.error.flatten().fieldErrors,
	);
	throw new Error("Invalid environment configuration");
}

const env = parsed.data;

/** Mirrors `app.config.settings` — same field names, camelCase per TS convention. */
export const settings = {
	databaseUrl: env.DATABASE_URL,
	apiTitle: env.API_TITLE,
	apiVersion: env.API_VERSION,
	debug: env.DEBUG,
	secretKey: env.SECRET_KEY,
	algorithm: env.ALGORITHM,
	accessTokenExpireMinutes: env.ACCESS_TOKEN_EXPIRE_MINUTES,
	corsOrigins: env.CORS_ORIGINS,
	smtpHost: env.SMTP_HOST,
	smtpPort: env.SMTP_PORT,
	smtpUsername: env.SMTP_USERNAME,
	smtpPassword: env.SMTP_PASSWORD,
	smtpFromEmail: env.SMTP_FROM_EMAIL,
	smtpFromName: env.SMTP_FROM_NAME,
	smtpTls: env.SMTP_TLS,
	invitationExpireHours: env.INVITATION_EXPIRE_HOURS,
	frontendUrl: env.FRONTEND_URL,
	redisUrl: env.REDIS_URL,
	backendBaseUrl: env.BACKEND_BASE_URL,
	aiCaBundlePath: env.AI_CA_BUNDLE_PATH,
} as const;
