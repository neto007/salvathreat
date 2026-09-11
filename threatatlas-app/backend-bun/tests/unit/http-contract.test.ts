/**
 * End-to-end contract test: drives the real Hono `app` (in-process, via
 * `app.fetch` — no separate server process) against the actual shared
 * Postgres database used by the Python backend. Every expected body/status
 * below was captured live from the running Python container with `curl`
 * (see docs/bun-migration-plan.md §5 and the Fase 0/1 completion report) —
 * this test freezes that contract so a future change can't silently drift
 * from it.
 *
 * Requires the docker-compose Postgres to be reachable (DATABASE_URL env,
 * defaults to the one in `.env`). Creates and deletes its own product; does
 * not touch other rows.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { app } from "../../src/main";

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";

async function login(email: string, password: string) {
	return app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, password }),
	});
}

describe("GET /health", () => {
	test("reports healthy against the real database", async () => {
		const res = await app.request("/health");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "healthy" });
	});
});

describe("auth contract (captured live from the Python backend)", () => {
	test("missing bearer -> 401 Not authenticated", async () => {
		const res = await app.request("/api/products");
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ detail: "Not authenticated" });
	});

	test("garbage bearer -> 401 Could not validate credentials", async () => {
		const res = await app.request("/api/products", {
			headers: { authorization: "Bearer bogus.token.here" },
		});
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({
			detail: "Could not validate credentials",
		});
	});

	test("wrong password -> 401 Incorrect email or password", async () => {
		const res = await login(ADMIN_EMAIL, "wrong");
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ detail: "Incorrect email or password" });
	});

	test("missing fields -> 422 with Pydantic-shaped detail", async () => {
		const res = await app.request("/api/auth/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "missing",
					loc: ["body", "email"],
					msg: "Field required",
					input: {},
				},
				{
					type: "missing",
					loc: ["body", "password"],
					msg: "Field required",
					input: {},
				},
			],
		});
	});

	test("register is disabled -> 403", async () => {
		const res = await app.request("/api/auth/register", { method: "POST" });
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			detail:
				"Direct registration is disabled. Please use an invitation link from an administrator.",
		});
	});

	test("correct login -> 200 with a bearer token usable on /me", async () => {
		const loginRes = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		expect(loginRes.status).toBe(200);
		const { access_token, token_type } = (await loginRes.json()) as {
			access_token: string;
			token_type: string;
		};
		expect(token_type).toBe("bearer");

		const meRes = await app.request("/api/auth/me", {
			headers: { authorization: `Bearer ${access_token}` },
		});
		expect(meRes.status).toBe(200);
		const me = await meRes.json();
		expect(me).toMatchObject({
			email: ADMIN_EMAIL,
			username: "admin",
			role: "admin",
			effective_role: "admin",
			is_active: true,
			ldap_provider: null,
		});
	});
});

describe("products CRUD (shared DB — cleans up after itself)", () => {
	let token: string;
	let createdId: number;

	test("login as admin", async () => {
		const res = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const body = (await res.json()) as { access_token: string };
		token = body.access_token;
		expect(token).toBeTruthy();
	});

	test("create -> 201, can_edit true, name preserved", async () => {
		const res = await app.request("/api/products", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ name: "http-contract-test-product" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: number;
			can_edit: boolean;
			name: string;
		};
		expect(body.can_edit).toBe(true);
		expect(body.name).toBe("http-contract-test-product");
		createdId = body.id;
	});

	test("get by id -> 200", async () => {
		const res = await app.request(`/api/products/${createdId}`, {
			headers: { authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(200);
	});

	test("update -> updated_at advances (regression: caught missing @updatedAt on Prisma introspection)", async () => {
		const before = await (
			await app.request(`/api/products/${createdId}`, {
				headers: { authorization: `Bearer ${token}` },
			})
		).json();
		await new Promise((r) => setTimeout(r, 5));
		const res = await app.request(`/api/products/${createdId}`, {
			method: "PUT",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ description: "updated" }),
		});
		expect(res.status).toBe(200);
		const after = (await res.json()) as {
			description: string;
			updated_at: string;
		};
		expect(after.description).toBe("updated");
		expect(new Date(after.updated_at).getTime()).toBeGreaterThan(
			new Date((before as { updated_at: string }).updated_at).getTime(),
		);
	});

	test("delete -> 204, then 404", async () => {
		const del = await app.request(`/api/products/${createdId}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${token}` },
		});
		expect(del.status).toBe(204);

		const getAfter = await app.request(`/api/products/${createdId}`, {
			headers: { authorization: `Bearer ${token}` },
		});
		expect(getAfter.status).toBe(404);
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	await prisma.$disconnect();
});
