/**
 * Port of `backend/app/routers/users.py`.
 *
 * `GET /me` and `PUT /me`(`/password`) run for any authenticated user; every
 * other endpoint here (`GET /`, `POST /`, `PUT /{id}`, `DELETE /{id}`) is
 * admin-only via `require_admin`, which — unlike `products.py`'s two
 * `role`-only checks (see file-level comment in `../routers/products.ts` and
 * finding #2 in docs/bun-migration-findings.md) — correctly gates on
 * `effective_role` here, same as `requireAdmin` in `auth/permissions.ts`.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { getPasswordHash, verifyPassword } from "../auth/password";
import { requireAdmin } from "../auth/permissions";
import type { AuthUser, Role } from "../auth/types";
import { computeEffectiveRole } from "../auth/types";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	AdminUserUpdateSchema,
	PasswordChangeSchema,
	parsePydanticJsonBody,
	serializeUser,
	UserCreateByAdminSchema,
	UserUpdateSchema,
} from "../schemas/user";

export const usersRouter = new Hono<AppEnv>();
usersRouter.use("*", requireAuth);

const userWithGroupsInclude = {
	user_groups: { include: { groups: true } },
} as const;

type UserRow = {
	id: number;
	email: string;
	username: string;
	full_name: string | null;
	is_active: boolean;
	role: Role;
	ldap_provider: string | null;
	created_at: Date;
	locale: string;
	user_groups: { groups: { role: Role } }[];
};

/** Same shape `dependencies.ts::toAuthUser` builds — kept local here to avoid touching that file (see docs/bun-migration-plan.md §4). */
function toAuthUser(row: UserRow): AuthUser {
	const groupRoles = row.user_groups.map((ug) => ug.groups.role);
	return {
		id: row.id,
		email: row.email,
		username: row.username,
		fullName: row.full_name,
		isActive: row.is_active,
		role: row.role,
		effectiveRole: computeEffectiveRole(row.role, groupRoles),
		ldapProvider: row.ldap_provider,
		createdAt: row.created_at,
		locale: row.locale,
	};
}

usersRouter.get("/", async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);

	const users = await prisma.users.findMany({ include: userWithGroupsInclude });
	return c.json(users.map((u) => serializeUser(toAuthUser(u))));
});

usersRouter.post("/", async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);
	const { data: userData } = await parsePydanticJsonBody(
		c,
		UserCreateByAdminSchema,
	);

	if (await prisma.users.findUnique({ where: { email: userData.email } })) {
		throw new HttpError(400, "Email already registered");
	}
	if (
		await prisma.users.findUnique({ where: { username: userData.username } })
	) {
		throw new HttpError(400, "Username already taken");
	}

	const newUser = await prisma.users.create({
		data: {
			email: userData.email,
			username: userData.username,
			full_name: userData.full_name ?? null,
			hashed_password: await getPasswordHash(userData.password),
			role: userData.role,
			is_active: true,
			// SQLAlchemy applies this as a Python-side column default (see
			// `backend/app/models/user.py::is_superuser`), invisible to
			// `prisma db pull` — must be set explicitly here.
			is_superuser: false,
		},
		include: userWithGroupsInclude,
	});

	return c.json(serializeUser(toAuthUser(newUser)), 201);
});

usersRouter.get("/me", async (c) => {
	const currentUser = getCurrentUser(c);
	const mfa = await prisma.user_mfa.findUnique({
		where: { user_id: currentUser.id },
	});
	return c.json({
		...serializeUser(currentUser),
		mfa_enabled: mfa?.enabled ?? false,
	});
});

usersRouter.put("/me", async (c) => {
	const currentUser = getCurrentUser(c);
	const { data: body, raw } = await parsePydanticJsonBody(c, UserUpdateSchema);
	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];

	if (
		rawKeys.includes("email") &&
		body.email !== currentUser.email &&
		(await prisma.users.findUnique({
			where: { email: body.email ?? undefined },
		}))
	) {
		throw new HttpError(400, "Email already registered");
	}

	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key === "password") {
			data.hashed_password = await getPasswordHash(body.password as string);
		} else if (key in body) {
			data[key] = (body as Record<string, unknown>)[key];
		}
	}

	const updated = await prisma.users.update({
		where: { id: currentUser.id },
		data,
		include: userWithGroupsInclude,
	});
	const mfa = await prisma.user_mfa.findUnique({
		where: { user_id: currentUser.id },
	});
	return c.json({
		...serializeUser(toAuthUser(updated)),
		mfa_enabled: mfa?.enabled ?? false,
	});
});

usersRouter.put("/me/password", async (c) => {
	const currentUser = getCurrentUser(c);
	const { data: passwordData } = await parsePydanticJsonBody(
		c,
		PasswordChangeSchema,
	);

	const row = await prisma.users.findUnique({ where: { id: currentUser.id } });
	if (
		!row?.hashed_password ||
		!(await verifyPassword(passwordData.current_password, row.hashed_password))
	) {
		throw new HttpError(400, "Current password is incorrect");
	}

	await prisma.users.update({
		where: { id: currentUser.id },
		data: { hashed_password: await getPasswordHash(passwordData.new_password) },
	});

	return c.json({ message: "Password changed successfully" });
});

usersRouter.put("/:userId", async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);
	const userId = Number(c.req.param("userId"));
	const { data: body, raw } = await parsePydanticJsonBody(
		c,
		AdminUserUpdateSchema,
	);
	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];

	const user = await prisma.users.findUnique({ where: { id: userId } });
	if (!user) {
		throw new HttpError(404, "User not found");
	}

	if (
		rawKeys.includes("email") &&
		body.email !== user.email &&
		(await prisma.users.findUnique({
			where: { email: body.email ?? undefined },
		}))
	) {
		throw new HttpError(400, "Email already registered");
	}
	if (
		rawKeys.includes("username") &&
		body.username !== user.username &&
		(await prisma.users.findUnique({
			where: { username: body.username ?? undefined },
		}))
	) {
		throw new HttpError(400, "Username already taken");
	}

	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key === "password") {
			data.hashed_password = await getPasswordHash(body.password as string);
		} else if (key in body) {
			data[key] = (body as Record<string, unknown>)[key];
		}
	}

	const updated = await prisma.users.update({
		where: { id: userId },
		data,
		include: userWithGroupsInclude,
	});
	return c.json(serializeUser(toAuthUser(updated)));
});

usersRouter.delete("/:userId", async (c) => {
	const currentUser = getCurrentUser(c);
	requireAdmin(currentUser);
	const userId = Number(c.req.param("userId"));

	if (currentUser.id === userId) {
		throw new HttpError(400, "Cannot delete your own account");
	}

	const user = await prisma.users.findUnique({ where: { id: userId } });
	if (!user) {
		throw new HttpError(404, "User not found");
	}

	await prisma.users.delete({ where: { id: userId } });
	return c.body(null, 204);
});
