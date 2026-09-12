/**
 * Contract tests for `backend/app/routers/integrations.py`'s port
 * (`src/routers/integrations.ts`). The config CRUD endpoints (`GET`/`PUT`/
 * `DELETE /jira`) are exercised with real HTTP requests against a throwaway
 * Hono app + the shared Postgres DB, same pattern as `api-tokens.test.ts` /
 * `groups.test.ts`. The Jira-calling endpoints (`/jira/test`,
 * `/jira/projects`, `/jira/issues`) are exercised against a tiny local
 * `Bun.serve()` fake Jira server (no such "fake external service" helper
 * existed yet in `tests/` for this codebase — this is the first router that
 * calls out to a real third-party HTTP API) instead of hitting
 * api.atlassian.com. Cleans up the `user_integrations` row it creates for
 * the admin user in `afterAll`.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { decryptApiKey } from "../../src/ai/encryption";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";
import { integrationsRouter } from "../../src/routers/integrations";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.route("/api/integrations", integrationsRouter);
app.onError(errorHandler);

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";

async function login(): Promise<string> {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

function authHeaders(token: string) {
	return {
		authorization: `Bearer ${token}`,
		"content-type": "application/json",
	};
}

let token: string;
let adminUserId: number;

describe("integrations router (Jira) — shared DB, cleans up after itself", () => {
	test("login as admin", async () => {
		token = await login();
		expect(token).toBeTruthy();
		const { prisma } = await import("../../src/database");
		const user = await prisma.users.findUniqueOrThrow({
			where: { email: ADMIN_EMAIL },
		});
		adminUserId = user.id;

		// Start from a clean slate in case a previous run left a row behind.
		await prisma.user_integrations.deleteMany({
			where: { user_id: adminUserId, type: "jira" },
		});
	});

	test("missing bearer -> 401", async () => {
		const res = await app.request("/api/integrations/jira");
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ detail: "Not authenticated" });
	});

	test("GET /jira -> unconfigured baseline, exact field order", async () => {
		const res = await app.request("/api/integrations/jira", {
			headers: authHeaders(token),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;
		expect(Object.keys(body)).toEqual([
			"jira_url",
			"jira_email",
			"jira_token_masked",
			"jira_project_key",
			"configured",
		]);
		expect(body).toEqual({
			jira_url: null,
			jira_email: null,
			jira_token_masked: "****",
			jira_project_key: null,
			configured: false,
		});
	});

	test("DELETE /jira when unconfigured -> 404", async () => {
		const res = await app.request("/api/integrations/jira", {
			method: "DELETE",
			headers: authHeaders(token),
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({
			detail: "No JIRA integration configured",
		});
	});

	test("POST /jira/test, GET /jira/projects, POST /jira/issues -> 400 when unconfigured", async () => {
		const testRes = await app.request("/api/integrations/jira/test", {
			method: "POST",
			headers: authHeaders(token),
		});
		expect(testRes.status).toBe(400);
		expect(await testRes.json()).toEqual({
			detail: "No JIRA integration configured",
		});

		const projectsRes = await app.request("/api/integrations/jira/projects", {
			headers: authHeaders(token),
		});
		expect(projectsRes.status).toBe(400);
		expect(await projectsRes.json()).toEqual({
			detail: "No JIRA integration configured",
		});

		const issuesRes = await app.request("/api/integrations/jira/issues", {
			method: "POST",
			headers: authHeaders(token),
			body: JSON.stringify({ summary: "s", description: "d" }),
		});
		expect(issuesRes.status).toBe(400);
		expect(await issuesRes.json()).toEqual({
			detail: "No JIRA integration configured",
		});
	});

	test("PUT /jira missing fields -> 422 shape matches FastAPI", async () => {
		const res = await app.request("/api/integrations/jira", {
			method: "PUT",
			headers: authHeaders(token),
			body: JSON.stringify({ jira_url: "https://x.com" }),
		});
		expect(res.status).toBe(422);
		const body = (await res.json()) as { detail: unknown[] };
		expect(body.detail).toEqual([
			{
				type: "missing",
				loc: ["body", "jira_email"],
				msg: "Field required",
				input: { jira_url: "https://x.com" },
			},
			{
				type: "missing",
				loc: ["body", "jira_token"],
				msg: "Field required",
				input: { jira_url: "https://x.com" },
			},
			{
				type: "missing",
				loc: ["body", "jira_project_key"],
				msg: "Field required",
				input: { jira_url: "https://x.com" },
			},
		]);
	});

	test("PUT /jira -> 200, trims trailing slash, uppercases project key, never leaks the plaintext token", async () => {
		const res = await app.request("/api/integrations/jira", {
			method: "PUT",
			headers: authHeaders(token),
			body: JSON.stringify({
				jira_url: "https://bun-test.atlassian.net/",
				jira_email: "bun-test@example.com",
				jira_token: "bun-test-plaintext-secret",
				jira_project_key: "proj",
			}),
		});
		expect(res.status).toBe(200);
		const raw = await res.text();
		expect(raw).not.toContain("bun-test-plaintext-secret");
		const body = JSON.parse(raw);
		expect(Object.keys(body)).toEqual([
			"jira_url",
			"jira_email",
			"jira_token_masked",
			"jira_project_key",
			"configured",
		]);
		expect(body).toEqual({
			jira_url: "https://bun-test.atlassian.net",
			jira_email: "bun-test@example.com",
			jira_token_masked: "****",
			jira_project_key: "PROJ",
			configured: true,
		});
	});

	test("GET /jira reflects the saved config", async () => {
		const res = await app.request("/api/integrations/jira", {
			headers: authHeaders(token),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			jira_url: "https://bun-test.atlassian.net",
			jira_email: "bun-test@example.com",
			jira_token_masked: "****",
			jira_project_key: "PROJ",
			configured: true,
		});
	});

	test("stored token round-trips through the real encryption/decryption path", async () => {
		const { prisma } = await import("../../src/database");
		const row = await prisma.user_integrations.findFirstOrThrow({
			where: { user_id: adminUserId, type: "jira" },
		});
		expect(row.jira_token_encrypted).not.toBeNull();
		expect(row.jira_token_encrypted).not.toContain("bun-test-plaintext-secret");
		expect(decryptApiKey(row.jira_token_encrypted as string)).toBe(
			"bun-test-plaintext-secret",
		);
	});

	test("encryption is compatible with a real value encrypted by the live Python backend", () => {
		// Captured live from the shared DB: `admin@acme.com` saved a Jira
		// config through the Python backend (POST :8001/api/integrations/jira)
		// with `jira_token: "supersecrettoken123"` and `SECRET_KEY` at its
		// compose default ("your-secret-key-here-change-in-production").
		// `app/routers/integrations.py` imports `decrypt_api_key` from
		// `app.ai.encryption` (the PBKDF2-keyed variant), NOT `app.auth.secrets`
		// (the SHA-256-keyed variant used for OIDC) — confirmed by reading the
		// import and by this round-trip. See docs/bun-migration-findings.md.
		const PYTHON_ENCRYPTED_TOKEN =
			"gAAAAABqo1v6EqhI7FWpDdYV_0UrC4Gr-4IibKV4tAtrxiu0D1KIJh1_Vn4fHLjdPWTsKPtmkVfwo6XFQ-S278c75uqGv-GXgudJxzucB1Lfj-n8GLOMC9w=";
		expect(decryptApiKey(PYTHON_ENCRYPTED_TOKEN)).toBe("supersecrettoken123");
	});

	test("DELETE /jira -> 204, then GET -> unconfigured again", async () => {
		const del = await app.request("/api/integrations/jira", {
			method: "DELETE",
			headers: authHeaders(token),
		});
		expect(del.status).toBe(204);
		expect(await del.text()).toBe("");

		const getAfter = await app.request("/api/integrations/jira", {
			headers: authHeaders(token),
		});
		const afterBody = (await getAfter.json()) as { configured: boolean };
		expect(afterBody.configured).toBe(false);

		const delAgain = await app.request("/api/integrations/jira", {
			method: "DELETE",
			headers: authHeaders(token),
		});
		expect(delAgain.status).toBe(404);
	});

	describe("against a fake Jira server (stubbed HTTP, no real api.atlassian.com call)", () => {
		let fakeServer: ReturnType<typeof Bun.serve>;
		let fakeBaseUrl: string;
		let lastAuthHeader: string | null = null;
		let lastIssuePayload: unknown = null;

		const FAKE_EMAIL = "fake-jira-user@example.com";
		const FAKE_TOKEN = "fake-jira-api-token";

		async function configureAgainstFakeServer(projectKey = "DEFAULT") {
			const res = await app.request("/api/integrations/jira", {
				method: "PUT",
				headers: authHeaders(token),
				body: JSON.stringify({
					jira_url: fakeBaseUrl,
					jira_email: FAKE_EMAIL,
					jira_token: FAKE_TOKEN,
					jira_project_key: projectKey,
				}),
			});
			expect(res.status).toBe(200);
		}

		test("start fake server", () => {
			fakeServer = Bun.serve({
				port: 0,
				fetch(req) {
					const url = new URL(req.url);
					lastAuthHeader = req.headers.get("authorization");

					if (url.pathname === "/rest/api/3/myself") {
						return Response.json({
							displayName: "Fake Jira User",
							emailAddress: FAKE_EMAIL,
						});
					}
					if (url.pathname === "/rest/api/3/project") {
						return Response.json([
							{ key: "ABC", name: "Alpha Project", projectTypeKey: "software" },
							{ key: "", name: "No key, should be filtered out" },
							{ key: "XYZ", name: "No type field" },
						]);
					}
					if (url.pathname === "/rest/api/3/issue" && req.method === "POST") {
						return req.json().then((body) => {
							lastIssuePayload = body;
							return Response.json({ key: "ABC-123" }, { status: 201 });
						});
					}
					if (url.pathname === "/rest/api/3/broken") {
						return new Response("nope", { status: 404 });
					}
					return new Response("not found", { status: 404 });
				},
			});
			fakeBaseUrl = `http://127.0.0.1:${fakeServer.port}`;
			expect(fakeServer.port).toBeGreaterThan(0);
		});

		test("POST /jira/test -> 200, sends Basic auth for the stored credentials", async () => {
			await configureAgainstFakeServer();
			const res = await app.request("/api/integrations/jira/test", {
				method: "POST",
				headers: authHeaders(token),
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				ok: true,
				display_name: "Fake Jira User",
				email: FAKE_EMAIL,
			});
			const expectedAuth = `Basic ${Buffer.from(`${FAKE_EMAIL}:${FAKE_TOKEN}`).toString("base64")}`;
			expect(lastAuthHeader).toBe(expectedAuth);
		});

		test("GET /jira/projects -> maps fields in JiraProjectOut order, filters entries with no key", async () => {
			const res = await app.request("/api/integrations/jira/projects", {
				headers: authHeaders(token),
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as Record<string, unknown>[];
			expect(body).toEqual([
				{ key: "ABC", name: "Alpha Project", project_type: "software" },
				{ key: "XYZ", name: "No type field", project_type: "" },
			]);
			expect(Object.keys(body[0] as Record<string, unknown>)).toEqual([
				"key",
				"name",
				"project_type",
			]);
		});

		test("POST /jira/issues -> 201, sends ADF-wrapped description and the stored project key", async () => {
			const res = await app.request("/api/integrations/jira/issues", {
				method: "POST",
				headers: authHeaders(token),
				body: JSON.stringify({
					summary: "Something is broken",
					description: "Steps to reproduce...",
				}),
			});
			expect(res.status).toBe(201);
			const body = await res.json();
			expect(body).toEqual({
				key: "ABC-123",
				url: `${fakeBaseUrl}/browse/ABC-123`,
			});
			expect(lastIssuePayload).toEqual({
				fields: {
					project: { key: "DEFAULT" },
					summary: "Something is broken",
					description: {
						type: "doc",
						version: 1,
						content: [
							{
								type: "paragraph",
								content: [{ type: "text", text: "Steps to reproduce..." }],
							},
						],
					},
					issuetype: { name: "Bug" },
					priority: { name: "Medium" },
				},
			});
		});

		test("POST /jira/issues -> per-call project_key overrides the stored default", async () => {
			const res = await app.request("/api/integrations/jira/issues", {
				method: "POST",
				headers: authHeaders(token),
				body: JSON.stringify({
					summary: "s",
					description: "d",
					issue_type: "Task",
					priority: "High",
					project_key: "override",
				}),
			});
			expect(res.status).toBe(201);
			expect(
				(lastIssuePayload as { fields: { project: { key: string } } }).fields
					.project.key,
			).toBe("OVERRIDE");
		});

		test("non-2xx Jira response -> 400 with 'JIRA returned <status>: ...' detail", async () => {
			await configureAgainstFakeServer();
			// Point straight at a path the fake server 404s on by hitting /jira/test
			// against a base URL whose /rest/api/3/myself 404s (any unmatched path).
			const res = await app.request("/api/integrations/jira", {
				method: "PUT",
				headers: authHeaders(token),
				body: JSON.stringify({
					jira_url: `${fakeBaseUrl}/does-not-exist`,
					jira_email: FAKE_EMAIL,
					jira_token: FAKE_TOKEN,
					jira_project_key: "DEFAULT",
				}),
			});
			expect(res.status).toBe(200);

			const testRes = await app.request("/api/integrations/jira/test", {
				method: "POST",
				headers: authHeaders(token),
			});
			expect(testRes.status).toBe(400);
			const body = (await testRes.json()) as { detail: string };
			expect(body.detail.startsWith("JIRA returned 404: ")).toBe(true);
		});

		test("unreachable Jira host -> 502 'Could not reach JIRA: ...'", async () => {
			// Bind and immediately close a server to get a port nothing is
			// listening on anymore -> guaranteed connection refused, no timeout wait.
			const throwaway = Bun.serve({ port: 0, fetch: () => new Response("x") });
			const deadPort = throwaway.port;
			throwaway.stop(true);

			const putRes = await app.request("/api/integrations/jira", {
				method: "PUT",
				headers: authHeaders(token),
				body: JSON.stringify({
					jira_url: `http://127.0.0.1:${deadPort}`,
					jira_email: FAKE_EMAIL,
					jira_token: FAKE_TOKEN,
					jira_project_key: "DEFAULT",
				}),
			});
			expect(putRes.status).toBe(200);

			const res = await app.request("/api/integrations/jira/test", {
				method: "POST",
				headers: authHeaders(token),
			});
			expect(res.status).toBe(502);
			const body = (await res.json()) as { detail: string };
			expect(body.detail.startsWith("Could not reach JIRA: ")).toBe(true);
		});

		afterAll(() => {
			fakeServer.stop(true);
		});
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	await prisma.user_integrations.deleteMany({
		where: { user_id: adminUserId, type: "jira" },
	});
	await prisma.$disconnect();
});
