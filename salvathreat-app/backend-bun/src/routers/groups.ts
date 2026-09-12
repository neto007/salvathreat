/** Port of `backend/app/routers/groups.py` — admin CRUD for groups and membership. */
import { Prisma } from "@prisma/client";
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { requireAdmin } from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	GroupCreateSchema,
	type GroupMemberRow,
	GroupMemberUpdateSchema,
	type GroupRow,
	GroupUpdateSchema,
	serializeGroup,
	serializeGroupDetail,
} from "../schemas/group";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";

export const groupsRouter = new Hono<AppEnv>();
groupsRouter.use("*", requireAuth);

const withMembers = {
	include: { user_groups: { include: { users: true } } },
} as const;

function membersOf(group: {
	user_groups: { users: GroupMemberRow }[];
}): GroupMemberRow[] {
	return group.user_groups.map((ug) => ug.users);
}

async function loadGroupDetail(groupId: number) {
	const group = await prisma.groups.findUnique({
		where: { id: groupId },
		...withMembers,
	});
	if (!group) return null;
	return serializeGroupDetail(group, membersOf(group));
}

groupsRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const groups = await prisma.groups.findMany({ orderBy: { name: "asc" } });
	return c.json(groups.map(serializeGroup));
});

groupsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const body = await parseJsonBody(c, GroupCreateSchema);

	let group: GroupRow;
	try {
		group = await prisma.groups.create({
			data: { name: body.name, description: body.description, role: body.role },
		});
	} catch (err) {
		if (
			err instanceof Prisma.PrismaClientKnownRequestError &&
			err.code === "P2002"
		) {
			throw new HttpError(409, `Group '${body.name}' already exists`);
		}
		throw err;
	}
	return c.json(serializeGroupDetail(group, []), 201);
});

groupsRouter.get("/:groupId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const groupId = Number(c.req.param("groupId"));

	const detail = await loadGroupDetail(groupId);
	if (!detail) {
		throw new HttpError(404, "Group not found");
	}
	return c.json(detail);
});

groupsRouter.put("/:groupId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const groupId = Number(c.req.param("groupId"));
	const { data: body, raw } = await parseJsonBodyWithRaw(c, GroupUpdateSchema);

	const existing = await prisma.groups.findUnique({
		where: { id: groupId },
		...withMembers,
	});
	if (!existing) {
		throw new HttpError(404, "Group not found");
	}

	// `exclude_unset` equivalent: only fields present in the raw JSON body are applied.
	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];
	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (key in body) data[key] = (body as Record<string, unknown>)[key];
	}

	let updated: GroupRow;
	try {
		updated = await prisma.groups.update({ where: { id: groupId }, data });
	} catch (err) {
		if (
			err instanceof Prisma.PrismaClientKnownRequestError &&
			err.code === "P2002"
		) {
			throw new HttpError(409, "Group name already in use");
		}
		throw err;
	}
	return c.json(serializeGroupDetail(updated, membersOf(existing)));
});

groupsRouter.delete("/:groupId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const groupId = Number(c.req.param("groupId"));

	const existing = await prisma.groups.findUnique({ where: { id: groupId } });
	if (!existing) {
		throw new HttpError(404, "Group not found");
	}
	await prisma.groups.delete({ where: { id: groupId } });
	return c.body(null, 204);
});

groupsRouter.put("/:groupId/members", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const groupId = Number(c.req.param("groupId"));
	const body = await parseJsonBody(c, GroupMemberUpdateSchema);

	const existing = await prisma.groups.findUnique({ where: { id: groupId } });
	if (!existing) {
		throw new HttpError(404, "Group not found");
	}

	const userIds = body.user_ids;
	const users =
		userIds.length > 0
			? await prisma.users.findMany({ where: { id: { in: userIds } } })
			: [];
	const foundIds = new Set(users.map((u) => u.id));
	const missing = [...new Set(userIds)]
		.filter((id) => !foundIds.has(id))
		.sort((a, b) => a - b);
	if (missing.length > 0) {
		throw new HttpError(400, `Unknown user IDs: [${missing.join(", ")}]`);
	}

	await prisma.$transaction([
		prisma.user_groups.deleteMany({ where: { group_id: groupId } }),
		prisma.user_groups.createMany({
			data: userIds.map((userId) => ({ user_id: userId, group_id: groupId })),
		}),
	]);

	const detail = await loadGroupDetail(groupId);
	return c.json(detail);
});

groupsRouter.post("/:groupId/members/:userId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const groupId = Number(c.req.param("groupId"));
	const userId = Number(c.req.param("userId"));

	const existing = await prisma.groups.findUnique({ where: { id: groupId } });
	if (!existing) {
		throw new HttpError(404, "Group not found");
	}
	const targetUser = await prisma.users.findUnique({ where: { id: userId } });
	if (!targetUser) {
		throw new HttpError(404, "User not found");
	}

	const alreadyMember = await prisma.user_groups.findUnique({
		where: { user_id_group_id: { user_id: userId, group_id: groupId } },
	});
	if (!alreadyMember) {
		await prisma.user_groups.create({
			data: { user_id: userId, group_id: groupId },
		});
	}

	const detail = await loadGroupDetail(groupId);
	return c.json(detail);
});

groupsRouter.delete("/:groupId/members/:userId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const groupId = Number(c.req.param("groupId"));
	const userId = Number(c.req.param("userId"));

	const existing = await prisma.groups.findUnique({ where: { id: groupId } });
	if (!existing) {
		throw new HttpError(404, "Group not found");
	}

	// No-op if the user isn't a member — same as the Python list-comprehension filter.
	await prisma.user_groups.deleteMany({
		where: { group_id: groupId, user_id: userId },
	});

	const detail = await loadGroupDetail(groupId);
	return c.json(detail);
});
