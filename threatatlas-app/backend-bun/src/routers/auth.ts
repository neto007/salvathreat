/**
 * Port of `backend/app/routers/auth.py` — Fase 1 subset only (local login,
 * disabled self-registration, `/me`). OIDC, LDAP login and SCIM live in
 * Fase 7 of docs/bun-migration-plan.md and are not ported yet.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { createAccessToken } from "../auth/jwt";
import { verifyPassword } from "../auth/password";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import { LoginRequestSchema } from "../schemas/auth";
import { serializeUser } from "../schemas/user";
import { parseJsonBody } from "../validate";

export const authRouter = new Hono<AppEnv>();

authRouter.post("/register", () => {
	// Public registration is disabled — users must be invited.
	throw new HttpError(
		403,
		"Direct registration is disabled. Please use an invitation link from an administrator.",
	);
});

authRouter.post("/login", async (c) => {
	const loginData = await parseJsonBody(c, LoginRequestSchema);

	const user = await prisma.users.findUnique({
		where: { email: loginData.email },
	});

	if (
		!user ||
		user.ldap_provider !== null ||
		!user.hashed_password ||
		!(await verifyPassword(loginData.password, user.hashed_password))
	) {
		throw new HttpError(401, "Incorrect email or password", {
			"WWW-Authenticate": "Bearer",
		});
	}

	if (!user.is_active) {
		throw new HttpError(400, "Inactive user account");
	}

	const accessToken = await createAccessToken({ sub: String(user.id) });
	return c.json({ access_token: accessToken, token_type: "bearer" });
});

authRouter.get("/me", requireAuth, (c) => {
	const user = getCurrentUser(c);
	return c.json(serializeUser(user));
});
