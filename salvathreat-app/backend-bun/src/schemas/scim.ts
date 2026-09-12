/** Port of the serialization helpers and filter parser in `backend/app/routers/scim.py`. */
import { ScimError } from "../errors";

export const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
export const LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";

/** Raw isoformat() on a tz-aware Python datetime, not a Pydantic model — `+00:00`, not `Z`. Same pattern as finding #15. */
function isoOffset(d: Date): string {
  return d.toISOString().replace("Z", "+00:00");
}

interface ScimUserRow {
  id: number;
  scim_external_id: string | null;
  username: string;
  full_name: string | null;
  email: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  groups: { id: number; name: string }[];
}

export function userToScim(user: ScimUserRow, baseUrl: string) {
  const emails = user.email ? [{ value: user.email, primary: true, type: "work" }] : [];
  return {
    schemas: [USER_SCHEMA],
    id: String(user.id),
    externalId: user.scim_external_id,
    userName: user.username,
    name: { formatted: user.full_name || user.username },
    displayName: user.full_name || user.username,
    emails,
    active: Boolean(user.is_active),
    groups: user.groups.map((g) => ({ value: String(g.id), display: g.name, $ref: `${baseUrl}scim/v2/Groups/${g.id}` })),
    meta: {
      resourceType: "User",
      location: `${baseUrl}scim/v2/Users/${user.id}`,
      created: user.created_at ? isoOffset(user.created_at) : null,
      lastModified: user.updated_at ? isoOffset(user.updated_at) : null,
    },
  };
}

interface ScimGroupRow {
  id: number;
  scim_external_id: string | null;
  name: string;
  created_at: Date;
  updated_at: Date;
  members: { id: number; username: string }[];
}

export function groupToScim(group: ScimGroupRow, baseUrl: string) {
  return {
    schemas: [GROUP_SCHEMA],
    id: String(group.id),
    externalId: group.scim_external_id,
    displayName: group.name,
    members: group.members.map((m) => ({ value: String(m.id), display: m.username, $ref: `${baseUrl}scim/v2/Users/${m.id}` })),
    meta: {
      resourceType: "Group",
      location: `${baseUrl}scim/v2/Groups/${group.id}`,
      created: group.created_at ? isoOffset(group.created_at) : null,
      lastModified: group.updated_at ? isoOffset(group.updated_at) : null,
    },
  };
}

export function scimError(detail: string, code: number, scimType?: string): ScimError {
  return new ScimError(detail, code, scimType);
}

/** Tiny filter parser for list endpoints — covers `<attr> eq "<value>"`, same regex as the Python source. */
const FILTER_RE = /^\s*(\w+)\s+eq\s+"(.*)"\s*$/;

export function parseFilterAttr(attrMap: Record<string, string>, filterStr: string | null | undefined): { column: string; value: string } | null {
  if (!filterStr) return null;
  const m = FILTER_RE.exec(filterStr);
  if (!m) {
    throw scimError(`Unsupported filter expression: ${filterStr}`, 400, "invalidFilter");
  }
  const [, attr, value] = m as unknown as [string, string, string];
  const column = attrMap[attr];
  if (column === undefined) {
    throw scimError(`Unknown filter attribute: ${attr}`, 400, "invalidFilter");
  }
  return { column, value };
}

export const MEMBER_FILTER_RE = /members\[\s*value\s+eq\s+"(.*)"\s*\]/;
