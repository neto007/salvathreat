/**
 * Port of `backend/app/routers/scim.py` (RFC 7643/7644). Auth is the
 * dedicated SCIM bearer token (`verifyScimToken`), not the JWT/`ta_` scheme
 * used everywhere else — see `auth/scim.ts`.
 */
import { Hono } from "hono";
import { verifyScimToken } from "../auth/scim";
import { prisma } from "../database";
import type { AppEnv } from "../hono-env";
import { GROUP_SCHEMA, LIST_SCHEMA, MEMBER_FILTER_RE, USER_SCHEMA, groupToScim, parseFilterAttr, scimError, userToScim } from "../schemas/scim";

export const scimRouter = new Hono<AppEnv>();
scimRouter.use("*", verifyScimToken);

function baseUrlOf(c: { req: { url: string } }): string {
  return `${new URL(c.req.url).origin}/`;
}

const userWithGroups = { include: { user_groups: { include: { groups: { select: { id: true, name: true } } } } } } as const;
function userGroupsList(row: { user_groups: { groups: { id: number; name: string } }[] }) {
  return row.user_groups.map((ug) => ug.groups);
}

const groupWithMembers = { include: { user_groups: { include: { users: { select: { id: true, username: true } } } } } } as const;
function groupMembersList(row: { user_groups: { users: { id: number; username: string } }[] }) {
  return row.user_groups.map((ug) => ug.users);
}

// ── Discovery endpoints ───────────────────────────────────────────────────────

scimRouter.get("/ServiceProviderConfig", (c) => {
  return c.json({
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        name: "OAuth Bearer Token",
        description: "Authentication via OAuth 2.0 bearer token",
        specUri: "https://www.rfc-editor.org/info/rfc6750",
        type: "oauthbearertoken",
        primary: true,
      },
    ],
  });
});

scimRouter.get("/ResourceTypes", (c) => {
  const base = `${baseUrlOf(c)}scim/v2`;
  return c.json({
    schemas: [LIST_SCHEMA],
    totalResults: 2,
    Resources: [
      {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
        id: "User",
        name: "User",
        endpoint: "/Users",
        schema: USER_SCHEMA,
        meta: { location: `${base}/ResourceTypes/User`, resourceType: "ResourceType" },
      },
      {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
        id: "Group",
        name: "Group",
        endpoint: "/Groups",
        schema: GROUP_SCHEMA,
        meta: { location: `${base}/ResourceTypes/Group`, resourceType: "ResourceType" },
      },
    ],
  });
});

scimRouter.get("/Schemas", (c) => {
  const userAttrs = [
    { name: "userName", type: "string", required: true, uniqueness: "server" },
    { name: "displayName", type: "string" },
    { name: "active", type: "boolean" },
    { name: "emails", type: "complex", multiValued: true },
    { name: "name", type: "complex" },
    { name: "externalId", type: "string" },
    { name: "groups", type: "complex", multiValued: true, mutability: "readOnly" },
  ];
  const groupAttrs = [
    { name: "displayName", type: "string", required: true },
    { name: "members", type: "complex", multiValued: true },
    { name: "externalId", type: "string" },
  ];
  return c.json({
    schemas: [LIST_SCHEMA],
    totalResults: 2,
    Resources: [
      { id: USER_SCHEMA, name: "User", description: "User account", attributes: userAttrs },
      { id: GROUP_SCHEMA, name: "Group", description: "Group of users", attributes: groupAttrs },
    ],
  });
});

// ── Users ─────────────────────────────────────────────────────────────────────

scimRouter.get("/Users", async (c) => {
  const startIndex = Number(c.req.query("startIndex") ?? "1");
  const count = Number(c.req.query("count") ?? "100");
  const filter = c.req.query("filter");

  const parsed = parseFilterAttr({ userName: "username", externalId: "scim_external_id", email: "email" }, filter);
  const where = parsed ? { [parsed.column]: parsed.value } : {};

  const total = await prisma.users.count({ where });
  const items = await prisma.users.findMany({
    where,
    skip: Math.max(startIndex - 1, 0),
    take: Math.min(count, 200),
    ...userWithGroups,
  });

  const baseUrl = baseUrlOf(c);
  return c.json({
    schemas: [LIST_SCHEMA],
    totalResults: total,
    startIndex,
    itemsPerPage: items.length,
    Resources: items.map((u) => userToScim({ ...u, groups: userGroupsList(u) }, baseUrl)),
  });
});

interface ScimUserPayload {
  userName?: string;
  externalId?: string | null;
  active?: boolean;
  emails?: { value?: string; primary?: boolean }[];
  name?: { formatted?: string; givenName?: string; familyName?: string };
  displayName?: string;
}

function applyUserPayload(data: Record<string, unknown>, payload: ScimUserPayload, current: { full_name: string | null; email: string }) {
  if (payload.userName !== undefined) data.username = payload.userName;
  if (payload.externalId !== undefined) data.scim_external_id = payload.externalId;
  if (payload.active !== undefined) data.is_active = Boolean(payload.active);
  const emails = payload.emails ?? [];
  if (emails.length > 0) {
    const primary = emails.find((e) => e.primary) ?? emails[0];
    data.email = primary?.value || current.email;
  }
  const name = payload.name ?? {};
  if (name.formatted !== undefined) {
    data.full_name = name.formatted;
  } else if (name.givenName !== undefined || name.familyName !== undefined) {
    data.full_name = [name.givenName, name.familyName].filter(Boolean).join(" ") || current.full_name;
  } else if (payload.displayName !== undefined) {
    data.full_name = payload.displayName;
  }
}

scimRouter.post("/Users", async (c) => {
  const payload = (await c.req.json().catch(() => ({}))) as ScimUserPayload;
  const username = payload.userName;
  if (!username) {
    throw scimError("userName is required", 400, "invalidValue");
  }

  let existing = null;
  if (payload.externalId) {
    existing = await prisma.users.findFirst({ where: { scim_external_id: payload.externalId } });
  }
  if (!existing) {
    existing = await prisma.users.findFirst({ where: { username } });
  }
  if (existing) {
    throw scimError("User already exists", 409, "uniqueness");
  }

  // `is_superuser` has no DB-level default (SQLAlchemy's `default=False` is
  // client-side, invisible to `prisma db pull` — same class of gap as
  // finding #3's `onupdate=func.now()`) — supply it explicitly or the
  // required-column create fails.
  const data: Record<string, unknown> = { username, email: username, role: "standard", is_active: true, is_superuser: false, hashed_password: null };
  applyUserPayload(data, payload, { full_name: null, email: username });

  const created = await prisma.users.create({
    data: data as Parameters<typeof prisma.users.create>[0]["data"],
    ...userWithGroups,
  });
  return c.json(userToScim({ ...created, groups: userGroupsList(created) }, baseUrlOf(c)), 201);
});

scimRouter.get("/Users/:userId", async (c) => {
  const userId = Number(c.req.param("userId"));
  const user = await prisma.users.findUnique({ where: { id: userId }, ...userWithGroups });
  if (!user) {
    throw scimError("User not found", 404);
  }
  return c.json(userToScim({ ...user, groups: userGroupsList(user) }, baseUrlOf(c)));
});

scimRouter.put("/Users/:userId", async (c) => {
  const userId = Number(c.req.param("userId"));
  const existing = await prisma.users.findUnique({ where: { id: userId } });
  if (!existing) {
    throw scimError("User not found", 404);
  }
  const payload = (await c.req.json().catch(() => ({}))) as ScimUserPayload;
  const data: Record<string, unknown> = {};
  applyUserPayload(data, payload, existing);

  const updated = await prisma.users.update({ where: { id: userId }, data, ...userWithGroups });
  return c.json(userToScim({ ...updated, groups: userGroupsList(updated) }, baseUrlOf(c)));
});

interface PatchOp {
  op?: string;
  path?: string | null;
  value?: unknown;
}

scimRouter.patch("/Users/:userId", async (c) => {
  const userId = Number(c.req.param("userId"));
  const existing = await prisma.users.findUnique({ where: { id: userId } });
  if (!existing) {
    throw scimError("User not found", 404);
  }

  const payload = (await c.req.json().catch(() => ({}))) as { Operations?: PatchOp[] };
  const data: Record<string, unknown> = {};

  for (const op of payload.Operations ?? []) {
    const verb = (op.op ?? "").toLowerCase();
    const path = op.path;
    const value = op.value;

    if ((verb === "replace" || verb === "add") && path == null && value && typeof value === "object" && !Array.isArray(value)) {
      applyUserPayload(data, value as ScimUserPayload, existing);
    } else if ((verb === "replace" || verb === "add") && path === "active") {
      data.is_active = Boolean(value);
    } else if ((verb === "replace" || verb === "add") && path === "userName") {
      data.username = value;
    } else if ((verb === "replace" || verb === "add") && path === "displayName") {
      data.full_name = value;
    } else if ((verb === "replace" || verb === "add") && path === "externalId") {
      data.scim_external_id = value;
    }
    // Else: ignore unsupported paths silently — most IdPs send extras the server doesn't model.
  }

  const updated = await prisma.users.update({ where: { id: userId }, data, ...userWithGroups });
  return c.json(userToScim({ ...updated, groups: userGroupsList(updated) }, baseUrlOf(c)));
});

scimRouter.delete("/Users/:userId", async (c) => {
  const userId = Number(c.req.param("userId"));
  const existing = await prisma.users.findUnique({ where: { id: userId } });
  if (!existing) {
    throw scimError("User not found", 404);
  }
  await prisma.users.delete({ where: { id: userId } });
  return c.body(null, 204);
});

// ── Groups ────────────────────────────────────────────────────────────────────

async function resolveMemberIds(values: { value?: string | number }[]): Promise<number[]> {
  const ids: number[] = [];
  for (const v of values ?? []) {
    if (v.value === undefined || v.value === null) continue;
    const n = Number(v.value);
    if (!Number.isInteger(n)) {
      throw scimError(`Invalid member id '${v.value}' — user IDs must be integers`, 400, "invalidValue");
    }
    ids.push(n);
  }
  if (ids.length === 0) return [];
  const users = await prisma.users.findMany({ where: { id: { in: ids } }, select: { id: true } });
  const found = new Set(users.map((u) => u.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw scimError(`Unknown member IDs: [${[...new Set(missing)].sort((a, b) => a - b).join(", ")}]`, 400, "invalidValue");
  }
  return ids;
}

async function setGroupMembers(groupId: number, memberIds: number[]) {
  await prisma.user_groups.deleteMany({ where: { group_id: groupId } });
  for (const userId of memberIds) {
    await prisma.user_groups.create({ data: { group_id: groupId, user_id: userId } });
  }
}

async function addGroupMembers(groupId: number, memberIds: number[]) {
  const existing = await prisma.user_groups.findMany({ where: { group_id: groupId }, select: { user_id: true } });
  const existingIds = new Set(existing.map((r) => r.user_id));
  for (const userId of memberIds) {
    if (!existingIds.has(userId)) {
      await prisma.user_groups.create({ data: { group_id: groupId, user_id: userId } });
    }
  }
}

scimRouter.get("/Groups", async (c) => {
  const startIndex = Number(c.req.query("startIndex") ?? "1");
  const count = Number(c.req.query("count") ?? "100");
  const filter = c.req.query("filter");

  const parsed = parseFilterAttr({ displayName: "name", externalId: "scim_external_id" }, filter);
  const where = parsed ? { [parsed.column]: parsed.value } : {};

  const total = await prisma.groups.count({ where });
  const items = await prisma.groups.findMany({ where, skip: Math.max(startIndex - 1, 0), take: Math.min(count, 200), ...groupWithMembers });

  const baseUrl = baseUrlOf(c);
  return c.json({
    schemas: [LIST_SCHEMA],
    totalResults: total,
    startIndex,
    itemsPerPage: items.length,
    Resources: items.map((g) => groupToScim({ ...g, members: groupMembersList(g) }, baseUrl)),
  });
});

interface ScimGroupPayload {
  displayName?: string;
  externalId?: string | null;
  members?: { value?: string | number }[];
}

scimRouter.post("/Groups", async (c) => {
  const payload = (await c.req.json().catch(() => ({}))) as ScimGroupPayload;
  const display = payload.displayName;
  if (!display) {
    throw scimError("displayName is required", 400, "invalidValue");
  }

  if (payload.externalId && (await prisma.groups.findFirst({ where: { scim_external_id: payload.externalId } }))) {
    throw scimError("Group already exists", 409, "uniqueness");
  }
  if (await prisma.groups.findFirst({ where: { name: display } })) {
    throw scimError("Group already exists", 409, "uniqueness");
  }

  const memberIds = await resolveMemberIds(payload.members ?? []);
  const group = await prisma.$transaction(async (tx) => {
    const created = await tx.groups.create({ data: { name: display, scim_external_id: payload.externalId ?? null, role: "read_only" } });
    for (const userId of memberIds) {
      await tx.user_groups.create({ data: { group_id: created.id, user_id: userId } });
    }
    return created;
  });

  const withMembers = await prisma.groups.findUniqueOrThrow({ where: { id: group.id }, ...groupWithMembers });
  return c.json(groupToScim({ ...withMembers, members: groupMembersList(withMembers) }, baseUrlOf(c)), 201);
});

scimRouter.get("/Groups/:groupId", async (c) => {
  const groupId = Number(c.req.param("groupId"));
  const group = await prisma.groups.findUnique({ where: { id: groupId }, ...groupWithMembers });
  if (!group) {
    throw scimError("Group not found", 404);
  }
  return c.json(groupToScim({ ...group, members: groupMembersList(group) }, baseUrlOf(c)));
});

scimRouter.put("/Groups/:groupId", async (c) => {
  const groupId = Number(c.req.param("groupId"));
  const existing = await prisma.groups.findUnique({ where: { id: groupId } });
  if (!existing) {
    throw scimError("Group not found", 404);
  }
  const payload = (await c.req.json().catch(() => ({}))) as ScimGroupPayload;

  const data: Record<string, unknown> = {};
  if (payload.displayName !== undefined) data.name = payload.displayName;
  if (payload.externalId !== undefined) data.scim_external_id = payload.externalId;

  await prisma.$transaction(async (tx) => {
    if (Object.keys(data).length > 0) await tx.groups.update({ where: { id: groupId }, data });
    if (payload.members !== undefined) {
      const memberIds = await resolveMemberIds(payload.members ?? []);
      await tx.user_groups.deleteMany({ where: { group_id: groupId } });
      for (const userId of memberIds) await tx.user_groups.create({ data: { group_id: groupId, user_id: userId } });
    }
  });

  const updated = await prisma.groups.findUniqueOrThrow({ where: { id: groupId }, ...groupWithMembers });
  return c.json(groupToScim({ ...updated, members: groupMembersList(updated) }, baseUrlOf(c)));
});

scimRouter.patch("/Groups/:groupId", async (c) => {
  const groupId = Number(c.req.param("groupId"));
  const existing = await prisma.groups.findUnique({ where: { id: groupId } });
  if (!existing) {
    throw scimError("Group not found", 404);
  }

  const payload = (await c.req.json().catch(() => ({}))) as { Operations?: PatchOp[] };

  for (const op of payload.Operations ?? []) {
    const verb = (op.op ?? "").toLowerCase();
    const path = op.path;
    const value = op.value;

    if ((verb === "replace" || verb === "add") && path == null && value && typeof value === "object" && !Array.isArray(value)) {
      const v = value as ScimGroupPayload;
      const data: Record<string, unknown> = {};
      if (v.displayName !== undefined) data.name = v.displayName;
      if (v.externalId !== undefined) data.scim_external_id = v.externalId;
      if (Object.keys(data).length > 0) await prisma.groups.update({ where: { id: groupId }, data });
      if (v.members !== undefined) {
        const memberIds = await resolveMemberIds(v.members ?? []);
        if (verb === "replace") await setGroupMembers(groupId, memberIds);
        else await addGroupMembers(groupId, memberIds);
      }
      continue;
    }

    if (path === "displayName" && (verb === "replace" || verb === "add")) {
      await prisma.groups.update({ where: { id: groupId }, data: { name: value as string } });
    } else if (path === "externalId" && (verb === "replace" || verb === "add")) {
      await prisma.groups.update({ where: { id: groupId }, data: { scim_external_id: value as string | null } });
    } else if (path === "members") {
      const memberValues = (value ?? []) as { value?: string | number }[];
      if (verb === "replace") {
        await setGroupMembers(groupId, await resolveMemberIds(memberValues));
      } else if (verb === "add") {
        await addGroupMembers(groupId, await resolveMemberIds(memberValues));
      } else if (verb === "remove") {
        const idsToRemove = new Set((memberValues ?? []).map((v) => Number(v.value)).filter((n) => !Number.isNaN(n)));
        if (idsToRemove.size > 0) {
          await prisma.user_groups.deleteMany({ where: { group_id: groupId, user_id: { in: [...idsToRemove] } } });
        }
      }
    } else {
      // Path can be an expression like `members[value eq "123"]` (Okta/Azure style).
      const m = path ? MEMBER_FILTER_RE.exec(path) : null;
      if (m && verb === "remove") {
        const uid = Number(m[1]);
        await prisma.user_groups.deleteMany({ where: { group_id: groupId, user_id: uid } });
      }
      // Else: ignore unknown path — tolerant behavior to avoid breaking sync.
    }
  }

  const updated = await prisma.groups.findUniqueOrThrow({ where: { id: groupId }, ...groupWithMembers });
  return c.json(groupToScim({ ...updated, members: groupMembersList(updated) }, baseUrlOf(c)));
});

scimRouter.delete("/Groups/:groupId", async (c) => {
  const groupId = Number(c.req.param("groupId"));
  const existing = await prisma.groups.findUnique({ where: { id: groupId } });
  if (!existing) {
    throw scimError("Group not found", 404);
  }
  await prisma.groups.delete({ where: { id: groupId } });
  return c.body(null, 204);
});
