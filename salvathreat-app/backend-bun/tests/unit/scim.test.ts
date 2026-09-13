/**
 * Real HTTP contract tests for SCIM 2.0 (RFC 7643/7644) against the live app
 * + shared Postgres database. Creates its own `scim_tokens` row directly via
 * Prisma (the admin-facing `/api/scim-tokens` CRUD router is separate,
 * ported independently) and its own users/groups, tagged and cleaned up.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateScimToken, hashScimToken } from "../../src/auth/scim";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

let rawToken: string;
let tokenId: number;
const createdUserIds: number[] = [];
const createdGroupIds: number[] = [];

function scimAuthed(path: string, init: RequestInit = {}) {
	return app.request(`/scim/v2${path}`, {
		...init,
		headers: {
			...(init.headers ?? {}),
			authorization: `Bearer ${rawToken}`,
			"content-type": "application/json",
		},
	});
}

beforeAll(async () => {
	rawToken = generateScimToken();
	const row = await prisma.scim_tokens.create({
		data: { name: "bun-test-scim-token", token_hash: hashScimToken(rawToken) },
	});
	tokenId = row.id;
});

afterAll(async () => {
	await prisma.user_groups
		.deleteMany({ where: { group_id: { in: createdGroupIds } } })
		.catch(() => {});
	await prisma.groups
		.deleteMany({ where: { id: { in: createdGroupIds } } })
		.catch(() => {});
	await prisma.users
		.deleteMany({ where: { id: { in: createdUserIds } } })
		.catch(() => {});
	await prisma.scim_tokens.delete({ where: { id: tokenId } }).catch(() => {});
});

describe("auth", () => {
	test("missing bearer -> 401 SCIM error envelope", async () => {
		const res = await app.request("/scim/v2/ServiceProviderConfig");
		expect(res.status).toBe(401);
		expect(res.headers.get("content-type")).toContain("application/scim+json");
		const body = (await res.json()) as {
			schemas: string[];
			detail: string;
			status: string;
		};
		expect(body.schemas).toEqual([
			"urn:ietf:params:scim:api:messages:2.0:Error",
		]);
		expect(body.detail).toBe("Missing SCIM bearer token");
		expect(body.status).toBe("401");
	});

	test("invalid bearer -> 401", async () => {
		const res = await app.request("/scim/v2/ServiceProviderConfig", {
			headers: { authorization: "Bearer bogus" },
		});
		expect(res.status).toBe(401);
		expect(((await res.json()) as { detail: string }).detail).toBe(
			"Invalid SCIM bearer token",
		);
	});

	test("valid bearer stamps last_used_at", async () => {
		const res = await scimAuthed("/ServiceProviderConfig");
		expect(res.status).toBe(200);
		const row = await prisma.scim_tokens.findUniqueOrThrow({
			where: { id: tokenId },
		});
		expect(row.last_used_at).not.toBeNull();
	});
});

describe("discovery", () => {
	test("ServiceProviderConfig", async () => {
		const res = await scimAuthed("/ServiceProviderConfig");
		const body = (await res.json()) as { patch: { supported: boolean } };
		expect(body.patch.supported).toBe(true);
	});

	test("ResourceTypes lists User and Group", async () => {
		const res = await scimAuthed("/ResourceTypes");
		const body = (await res.json()) as { Resources: { id: string }[] };
		expect(body.Resources.map((r) => r.id).sort()).toEqual(["Group", "User"]);
	});

	test("Schemas lists both core schemas", async () => {
		const res = await scimAuthed("/Schemas");
		const body = (await res.json()) as { totalResults: number };
		expect(body.totalResults).toBe(2);
	});
});

describe("Users", () => {
	let scimUserId: string;

	test("create -> 201 with SCIM envelope", async () => {
		const res = await scimAuthed("/Users", {
			method: "POST",
			body: JSON.stringify({
				userName: "bun-test-scim-user",
				externalId: "ext-1",
				active: true,
				name: { formatted: "Bun Test SCIM" },
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: string;
			schemas: string[];
			userName: string;
			displayName: string;
			active: boolean;
		};
		expect(body.schemas).toEqual([
			"urn:ietf:params:scim:schemas:core:2.0:User",
		]);
		expect(body.userName).toBe("bun-test-scim-user");
		expect(body.displayName).toBe("Bun Test SCIM");
		expect(body.active).toBe(true);
		scimUserId = body.id;
		createdUserIds.push(Number(scimUserId));
	});

	test("duplicate userName -> 409 uniqueness", async () => {
		const res = await scimAuthed("/Users", {
			method: "POST",
			body: JSON.stringify({ userName: "bun-test-scim-user" }),
		});
		expect(res.status).toBe(409);
		expect(((await res.json()) as { scimType: string }).scimType).toBe(
			"uniqueness",
		);
	});

	test("missing userName -> 400 invalidValue", async () => {
		const res = await scimAuthed("/Users", {
			method: "POST",
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { scimType: string }).scimType).toBe(
			"invalidValue",
		);
	});

	test("get by id", async () => {
		const res = await scimAuthed(`/Users/${scimUserId}`);
		expect(res.status).toBe(200);
		expect(((await res.json()) as { externalId: string }).externalId).toBe(
			"ext-1",
		);
	});

	test("get unknown id -> 404", async () => {
		const res = await scimAuthed("/Users/999999999");
		expect(res.status).toBe(404);
	});

	test("PUT replaces active + name", async () => {
		const res = await scimAuthed(`/Users/${scimUserId}`, {
			method: "PUT",
			body: JSON.stringify({ active: false, displayName: "Renamed Via PUT" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { active: boolean; displayName: string };
		expect(body.active).toBe(false);
		expect(body.displayName).toBe("Renamed Via PUT");
	});

	test("PATCH with path=active", async () => {
		const res = await scimAuthed(`/Users/${scimUserId}`, {
			method: "PATCH",
			body: JSON.stringify({
				Operations: [{ op: "replace", path: "active", value: true }],
			}),
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as { active: boolean }).active).toBe(true);
	});

	test("PATCH with no path and object value", async () => {
		const res = await scimAuthed(`/Users/${scimUserId}`, {
			method: "PATCH",
			body: JSON.stringify({
				Operations: [
					{ op: "replace", value: { displayName: "Patched Whole" } },
				],
			}),
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as { displayName: string }).displayName).toBe(
			"Patched Whole",
		);
	});

	test("list filters by userName eq", async () => {
		const res = await scimAuthed(
			`/Users?filter=${encodeURIComponent('userName eq "bun-test-scim-user"')}`,
		);
		const body = (await res.json()) as {
			totalResults: number;
			Resources: { userName: string }[];
		};
		expect(body.totalResults).toBe(1);
		expect(body.Resources[0]!.userName).toBe("bun-test-scim-user");
	});

	test("unsupported filter expression -> 400 invalidFilter", async () => {
		const res = await scimAuthed(
			`/Users?filter=${encodeURIComponent('userName sw "bun"')}`,
		);
		expect(res.status).toBe(400);
		expect(((await res.json()) as { scimType: string }).scimType).toBe(
			"invalidFilter",
		);
	});

	test("delete -> 204, then 404", async () => {
		const del = await scimAuthed(`/Users/${scimUserId}`, { method: "DELETE" });
		expect(del.status).toBe(204);
		const getAfter = await scimAuthed(`/Users/${scimUserId}`);
		expect(getAfter.status).toBe(404);
		createdUserIds.splice(createdUserIds.indexOf(Number(scimUserId)), 1);
	});
});

describe("Groups", () => {
	let scimGroupId: string;
	let memberUserId: number;

	beforeAll(async () => {
		const member = await prisma.users.create({
			data: {
				email: "bun-test-scim-member@t.example",
				username: "bun-test-scim-member",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		memberUserId = member.id;
		createdUserIds.push(memberUserId);
	});

	test("create with a member -> 201", async () => {
		const res = await scimAuthed("/Groups", {
			method: "POST",
			body: JSON.stringify({
				displayName: "bun-test-scim-group",
				members: [{ value: String(memberUserId) }],
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: string;
			displayName: string;
			members: { value: string }[];
		};
		expect(body.displayName).toBe("bun-test-scim-group");
		expect(body.members.map((m) => m.value)).toEqual([String(memberUserId)]);
		scimGroupId = body.id;
		createdGroupIds.push(Number(scimGroupId));
	});

	test("unknown member id -> 400 invalidValue", async () => {
		const res = await scimAuthed("/Groups", {
			method: "POST",
			body: JSON.stringify({
				displayName: "bun-test-scim-group-bad",
				members: [{ value: "999999999" }],
			}),
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { scimType: string }).scimType).toBe(
			"invalidValue",
		);
	});

	test("PATCH add member via members[value eq ...] style path is not required for add — use members path with add op", async () => {
		const second = await prisma.users.create({
			data: {
				email: "bun-test-scim-member2@t.example",
				username: "bun-test-scim-member2",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		createdUserIds.push(second.id);

		const res = await scimAuthed(`/Groups/${scimGroupId}`, {
			method: "PATCH",
			body: JSON.stringify({
				Operations: [
					{ op: "add", path: "members", value: [{ value: String(second.id) }] },
				],
			}),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { members: { value: string }[] };
		expect(body.members.map((m) => m.value).sort()).toEqual(
			[String(memberUserId), String(second.id)].sort(),
		);
	});

	test('PATCH remove member via members[value eq "id"] path expression (Azure/Okta style)', async () => {
		const res = await scimAuthed(`/Groups/${scimGroupId}`, {
			method: "PATCH",
			body: JSON.stringify({
				Operations: [
					{ op: "remove", path: `members[value eq "${memberUserId}"]` },
				],
			}),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { members: { value: string }[] };
		expect(body.members.map((m) => m.value)).not.toContain(
			String(memberUserId),
		);
	});

	test("PUT replaces membership entirely", async () => {
		const res = await scimAuthed(`/Groups/${scimGroupId}`, {
			method: "PUT",
			body: JSON.stringify({
				displayName: "bun-test-scim-group-renamed",
				members: [{ value: String(memberUserId) }],
			}),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			displayName: string;
			members: { value: string }[];
		};
		expect(body.displayName).toBe("bun-test-scim-group-renamed");
		expect(body.members.map((m) => m.value)).toEqual([String(memberUserId)]);
	});

	test("delete -> 204", async () => {
		const res = await scimAuthed(`/Groups/${scimGroupId}`, {
			method: "DELETE",
		});
		expect(res.status).toBe(204);
		createdGroupIds.splice(createdGroupIds.indexOf(Number(scimGroupId)), 1);
	});
});
