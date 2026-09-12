/**
 * Contract tests for `backend/app/routers/api_tokens.py`'s port
 * (`src/routers/api-tokens.ts`). Real HTTP requests against a throwaway
 * Hono app + the shared Postgres DB. Creates and cleans up only its own
 * `bun-test-*` tokens.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { apiTokensRouter } from "../../src/routers/api-tokens";
import { authRouter } from "../../src/routers/auth";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/api-tokens", apiTokensRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";

async function login() {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

let token: string;
const createdIds: number[] = [];

describe("api-tokens router (shared DB — cleans up after itself)", () => {
	test("login as admin", async () => {
		token = await login();
		expect(token).toBeTruthy();
	});

	test("missing bearer -> 401", async () => {
		const res = await app.request("/api/api-tokens");
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ detail: "Not authenticated" });
	});

	test("create -> 201, raw token shown once, shape matches Python contract", async () => {
		const res = await app.request("/api/api-tokens", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ name: "bun-test-token" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			name: string;
			prefix: string;
			last_used_at: string | null;
			expires_at: string | null;
			created_at: string;
			token: string;
		};
		expect(Object.keys(body)).toEqual([
			"id",
			"name",
			"prefix",
			"last_used_at",
			"expires_at",
			"created_at",
			"token",
		]);
		expect(body.name).toBe("bun-test-token");
		expect(body.last_used_at).toBeNull();
		expect(body.expires_at).toBeNull();
		// ta_ prefix, crypto-random base64url raw value (43 chars after prefix,
		// matching Python's `secrets.token_urlsafe(32)`), first 10 chars stored as prefix.
		expect(body.token.startsWith("ta_")).toBe(true);
		expect(body.token.length).toBe(3 + 43);
		expect(body.prefix).toBe(body.token.slice(0, 10));
		expect(/^[A-Za-z0-9_-]+$/.test(body.token.slice(3))).toBe(true);
		createdIds.push(body.id);
	});

	test("raw token authenticates like a bearer JWT", async () => {
		// Use the just-created api token itself to call the same protected route.
		const listRes = await app.request("/api/api-tokens");
		expect(listRes.status).toBe(401); // sanity: no header still 401

		const created = await app.request("/api/api-tokens", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ name: "bun-test-token-auth-check" }),
		});
		const { token: raw, id } = (await created.json()) as {
			token: string;
			id: number;
		};
		createdIds.push(id);

		const viaRawToken = await app.request("/api/api-tokens", {
			headers: { authorization: `Bearer ${raw}` },
		});
		expect(viaRawToken.status).toBe(200);
	});

	test("list -> newest first, hash never exposed", async () => {
		const res = await app.request("/api/api-tokens", {
			headers: { authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>[];
		expect(body.length).toBeGreaterThanOrEqual(2);
		for (const row of body) {
			expect(row).not.toHaveProperty("token");
			expect(row).not.toHaveProperty("token_hash");
		}
		const mine = body.filter((r) => createdIds.includes(r.id as number));
		expect(mine.length).toBe(2);
		// newest first
		const created0 = new Date(mine[0]!.created_at as string).getTime();
		const created1 = new Date(mine[1]!.created_at as string).getTime();
		expect(created0).toBeGreaterThanOrEqual(created1);
	});

	test("delete -> 204, then delete again -> 404", async () => {
		const id = createdIds[0]!;
		const del = await app.request(`/api/api-tokens/${id}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(del.status).toBe(204);

		const delAgain = await app.request(`/api/api-tokens/${id}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(delAgain.status).toBe(404);
		expect(await delAgain.json()).toEqual({ detail: "Token not found" });
		createdIds.shift();
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	if (createdIds.length > 0) {
		await prisma.api_tokens.deleteMany({ where: { id: { in: createdIds } } });
	}
	await prisma.$disconnect();
});
