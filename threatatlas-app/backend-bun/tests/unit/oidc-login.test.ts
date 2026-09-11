/**
 * Real integration test for generic OIDC SSO login (`backend/app/routers/auth.py`'s
 * `/oidc/*` endpoints, ported to `src/routers/auth.ts`), against a real
 * Keycloak instance (realm "threatatlas", client "threatatlas", test user
 * alice@threatatlas.dev — see docs/scim-keycloak.md).
 *
 * Not a mock: drives the actual authorization-code round trip — our
 * `/login` redirect, a real Keycloak login form submission, and our
 * `/callback` handler performing real discovery + token exchange + id_token
 * validation via `openid-client`. Skips itself (not fails) if Keycloak isn't
 * reachable, so the rest of the suite stays green without the dev overlay.
 *
 * Keycloak's registered redirect URI for this realm/client is hardcoded to
 * `http://localhost:8000/api/auth/oidc/keycloak/callback` (see
 * keycloak/realm-threatatlas.json), so requests are built with that
 * absolute origin regardless of which port the test runner itself binds to.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { encryptSecret } from "../../src/auth/secrets";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const KEYCLOAK_ORIGIN = "http://localhost:8180";
const BACKEND_ORIGIN = "http://localhost:8000";

let keycloakAvailable = false;
let providerId: number;
const createdUserIds: number[] = [];

function extractSetCookie(res: Response): string | undefined {
	const raw = res.headers.get("set-cookie");
	if (!raw) return undefined;
	return raw.split(";")[0];
}

beforeAll(async () => {
	try {
		const res = await fetch(
			`${KEYCLOAK_ORIGIN}/realms/threatatlas/.well-known/openid-configuration`,
			{ signal: AbortSignal.timeout(2000) },
		);
		keycloakAvailable = res.ok;
	} catch {
		keycloakAvailable = false;
	}
	if (!keycloakAvailable) return;

	const existing = await prisma.oidc_providers.findFirst({
		where: { name: "keycloak" },
	});
	if (existing) await prisma.oidc_providers.delete({ where: { id: existing.id } });

	const provider = await prisma.oidc_providers.create({
		data: {
			name: "keycloak",
			display_name: "Bun Test Keycloak",
			issuer: `${KEYCLOAK_ORIGIN}/realms/threatatlas`,
			client_id: "threatatlas",
			client_secret_encrypted: encryptSecret("threatatlas-dev-secret"),
			scopes: "openid email profile",
			is_enabled: true,
		},
	});
	providerId = provider.id;
});

afterAll(async () => {
	for (const id of createdUserIds) {
		await prisma.users.delete({ where: { id } }).catch(() => {});
	}
	if (providerId) {
		await prisma.oidc_providers.delete({ where: { id: providerId } }).catch(() => {});
	}
});

describe("OIDC SSO login", () => {
	test("lists the enabled provider", async () => {
		if (!keycloakAvailable) return;
		const res = await app.request("/api/auth/oidc/providers");
		expect(res.status).toBe(200);
		const body = (await res.json()) as Array<{ name: string; login_url: string }>;
		const entry = body.find((p) => p.name === "keycloak");
		expect(entry).toBeDefined();
		expect(entry?.login_url).toBe("/api/auth/oidc/keycloak/login");
	});

	test("404s for an unknown or disabled provider", async () => {
		const res = await app.request(
			`${BACKEND_ORIGIN}/api/auth/oidc/does-not-exist/login`,
		);
		expect(res.status).toBe(404);
		const body = (await res.json()) as { detail: string };
		expect(body.detail).toBe(
			"OIDC provider 'does-not-exist' is not configured or disabled",
		);
	});

	test("callback redirects to mismatching_state without a prior login cookie", async () => {
		if (!keycloakAvailable) return;
		const res = await app.request(
			`${BACKEND_ORIGIN}/api/auth/oidc/keycloak/callback?state=bogus&code=bogus`,
			{ redirect: "manual" },
		);
		expect(res.status).toBe(302);
		const location = res.headers.get("location") ?? "";
		expect(location).toContain("/login?error=mismatching_state");
	});

	test(
		"full authorization-code round trip against real Keycloak issues a JWT for alice",
		async () => {
			if (!keycloakAvailable) return;

			// 1) Hit our /login — real discovery + real state/nonce cookie.
			const loginRes = await app.request(
				`${BACKEND_ORIGIN}/api/auth/oidc/keycloak/login`,
				{ redirect: "manual" },
			);
			expect(loginRes.status).toBe(302);
			const stateCookie = extractSetCookie(loginRes);
			expect(stateCookie).toBeDefined();
			const authorizeUrl = loginRes.headers.get("location");
			expect(authorizeUrl).toBeTruthy();
			expect(authorizeUrl).toContain(
				"redirect_uri=http%3A%2F%2Flocalhost%3A8000%2Fapi%2Fauth%2Foidc%2Fkeycloak%2Fcallback",
			);

			// 2) Fetch Keycloak's real login form (own session cookie).
			const formPageRes = await fetch(authorizeUrl as string);
			const kcCookie = extractSetCookie(formPageRes);
			const formHtml = await formPageRes.text();
			const actionMatch = formHtml.match(/action="([^"]+)"/);
			expect(actionMatch).toBeTruthy();
			const formAction = (actionMatch as RegExpMatchArray)[1].replace(/&amp;/g, "&");

			// 3) Submit real credentials for the seeded test user alice.
			const submitRes = await fetch(formAction, {
				method: "POST",
				redirect: "manual",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					...(kcCookie ? { Cookie: kcCookie } : {}),
				},
				body: new URLSearchParams({
					username: "alice@threatatlas.dev",
					password: "test123",
				}),
			});
			expect(submitRes.status).toBe(302);
			const callbackUrl = submitRes.headers.get("location");
			expect(callbackUrl).toBeTruthy();
			expect(callbackUrl).toContain(
				"/api/auth/oidc/keycloak/callback",
			);

			// 4) Hit our /callback with the real authorization code + our state cookie.
			const callbackPath = (callbackUrl as string).replace(BACKEND_ORIGIN, "");
			const finalRes = await app.request(`${BACKEND_ORIGIN}${callbackPath}`, {
				redirect: "manual",
				headers: { Cookie: stateCookie as string },
			});
			expect(finalRes.status).toBe(302);
			const redirectLocation = finalRes.headers.get("location") ?? "";
			expect(redirectLocation).toContain("/auth/callback?token=");

			const token = new URL(redirectLocation).searchParams.get("token");
			expect(token).toBeTruthy();

			// 5) The issued JWT resolves to alice's real, upserted user row.
			const meRes = await app.request(`${BACKEND_ORIGIN}/api/auth/me`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			expect(meRes.status).toBe(200);
			const me = (await meRes.json()) as { id: number; email: string };
			expect(me.email).toBe("alice@threatatlas.dev");
			createdUserIds.push(me.id);
		},
		15000,
	);
});
