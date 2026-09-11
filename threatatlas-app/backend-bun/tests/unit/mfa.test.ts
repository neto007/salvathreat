/**
 * Contract tests for the MFA (TOTP) endpoints added to `src/routers/auth.ts`
 * (Bun-only addition — see ../../src/auth/totp.ts). Real HTTP requests
 * against a throwaway Hono app + the shared Postgres DB.
 *
 * Deliberately does NOT touch the shared `admin@acme.com` account: a prior
 * incident in this suite (ai-config.test.ts/ai-conversations.test.ts) wiped
 * real config data via an unscoped `deleteMany({})` against the same shared
 * DB other tests and the live dev app use — leaving MFA enabled on the
 * shared admin account after a test run would be worse (it would lock
 * every other suite and the developer's own manual login out of the app).
 * A throwaway `bun-test-mfa-*` user is created directly via Prisma instead
 * (same pattern as groups.test.ts) and deleted in `afterAll`, cascading
 * away any `user_mfa`/`user_mfa_recovery_codes`/`mfa_challenges` rows it
 * created.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getPasswordHash } from "../../src/auth/password";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { authRouter } from "../../src/routers/auth";

const app = new Hono<AppEnv>();
app.route("/api/auth", authRouter);
app.onError(errorHandler);

const TEST_PASSWORD = "bun-test-mfa-Passw0rd!";

function authHeaders(token: string) {
	return {
		authorization: `Bearer ${token}`,
		"content-type": "application/json",
	};
}

async function login(email: string, password: string) {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, password }),
	});
	return res;
}

async function getMfaEnabled(bearerToken: string): Promise<boolean> {
	const res = await app.request("/api/auth/me", {
		headers: { authorization: `Bearer ${bearerToken}` },
	});
	const body = (await res.json()) as { mfa_enabled: boolean };
	return body.mfa_enabled;
}

let userId: number;
let userEmail: string;
let token: string;

describe("MFA (TOTP) — auth router (shared DB — creates/cleans up only its own throwaway user)", () => {
	test("setup: create a temporary user and log in", async () => {
		const { prisma } = await import("../../src/database");
		const suffix = Date.now();
		userEmail = `bun-test-mfa-${suffix}@example.com`;
		const user = await prisma.users.create({
			data: {
				email: userEmail,
				username: `bun-test-mfa-${suffix}`,
				hashed_password: await getPasswordHash(TEST_PASSWORD),
				full_name: "Bun Test MFA User",
				is_active: true,
				is_superuser: false,
				role: "standard",
			},
		});
		userId = user.id;

		const res = await login(userEmail, TEST_PASSWORD);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { access_token: string };
		expect(body.access_token).toBeTruthy();
		token = body.access_token;
	});

	let secret: string;

	test("POST /mfa/setup -> secret + otpauth_url, not yet enabled", async () => {
		const res = await app.request("/api/auth/mfa/setup", {
			method: "POST",
			headers: authHeaders(token),
			body: "{}",
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { secret: string; otpauth_url: string };
		expect(body.secret).toMatch(/^[A-Z2-7]{32}$/);
		expect(body.otpauth_url).toStartWith("otpauth://totp/ThreatAtlas:");
		secret = body.secret;

		const { prisma } = await import("../../src/database");
		const row = await prisma.user_mfa.findUnique({
			where: { user_id: userId },
		});
		expect(row?.enabled).toBe(false);
		expect(await getMfaEnabled(token)).toBe(false);
	});

	test("login before confirm still returns a normal token (setup alone does not enable MFA)", async () => {
		const res = await login(userEmail, TEST_PASSWORD);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;
		expect(body.access_token).toBeTruthy();
		expect(body.mfa_required).toBeUndefined();
	});

	test("POST /mfa/confirm with a wrong code -> 401", async () => {
		const res = await app.request("/api/auth/mfa/confirm", {
			method: "POST",
			headers: authHeaders(token),
			body: JSON.stringify({ code: "000000" }),
		});
		expect(res.status).toBe(401);
	});

	async function currentTotpCode(): Promise<string> {
		const { createHmac } = await import("node:crypto");
		function base32Decode(str: string): Buffer {
			const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
			let bits = 0;
			let value = 0;
			const bytes: number[] = [];
			for (const char of str.toUpperCase()) {
				const idx = ALPHABET.indexOf(char);
				if (idx === -1) continue;
				value = (value << 5) | idx;
				bits += 5;
				if (bits >= 8) {
					bytes.push((value >>> (bits - 8)) & 0xff);
					bits -= 8;
				}
			}
			return Buffer.from(bytes);
		}
		const step = Math.floor(Date.now() / 1000 / 30);
		const counterBuf = Buffer.alloc(8);
		counterBuf.writeBigUInt64BE(BigInt(step));
		const mac = createHmac("sha1", base32Decode(secret))
			.update(counterBuf)
			.digest();
		const offset = mac[mac.length - 1]! & 0x0f;
		const bin =
			((mac[offset]! & 0x7f) << 24) |
			((mac[offset + 1]! & 0xff) << 16) |
			((mac[offset + 2]! & 0xff) << 8) |
			(mac[offset + 3]! & 0xff);
		return String(bin % 1_000_000).padStart(6, "0");
	}

	let recoveryCodes: string[];

	test("POST /mfa/confirm with a valid code -> enabled, 10 recovery codes", async () => {
		const code = await currentTotpCode();
		const res = await app.request("/api/auth/mfa/confirm", {
			method: "POST",
			headers: authHeaders(token),
			body: JSON.stringify({ code }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			enabled: boolean;
			recovery_codes: string[];
		};
		expect(body.enabled).toBe(true);
		expect(body.recovery_codes).toHaveLength(10);
		expect(new Set(body.recovery_codes).size).toBe(10);
		recoveryCodes = body.recovery_codes;

		// /mfa/confirm records the step its own code used as `last_used_step`
		// (matching the reference platform's replay guard exactly — see
		// ../../src/auth/totp.ts's verifyTotp doc comment: a code is only
		// accepted if its step is STRICTLY GREATER than the last redeemed
		// one). TOTP steps are aligned to the real 30-second epoch grid, not
		// to this test's start time, so whether the /mfa/verify test below
		// lands in the SAME 30s window as this confirm is down to which
		// second the suite happens to run at — a real, if narrow, product
		// behavior (an immediate re-login right after confirming can hit
		// the same step its own confirm just consumed), not something this
		// test should assert on. Reset it so the verify tests below aren't
		// at the mercy of that timing.
		const { prisma } = await import("../../src/database");
		await prisma.user_mfa.update({
			where: { user_id: userId },
			data: { last_used_step: 0n },
		});
		expect(await getMfaEnabled(token)).toBe(true);
	});

	test("POST /mfa/confirm again -> 409 (already confirmed)", async () => {
		const res = await app.request("/api/auth/mfa/confirm", {
			method: "POST",
			headers: authHeaders(token),
			body: JSON.stringify({ code: "123456" }),
		});
		expect(res.status).toBe(409);
	});

	let challenge: string;

	test("login with MFA enabled -> mfa_required challenge instead of a token", async () => {
		const res = await login(userEmail, TEST_PASSWORD);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			mfa_required?: boolean;
			mfa_challenge?: string;
		};
		expect(body.mfa_required).toBe(true);
		expect(body.mfa_challenge).toBeTruthy();
		challenge = body.mfa_challenge as string;
	});

	test("POST /mfa/verify with a wrong code -> 401, challenge survives", async () => {
		const res = await app.request("/api/auth/mfa/verify", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ mfa_challenge: challenge, code: "000000" }),
		});
		expect(res.status).toBe(401);
	});

	test("POST /mfa/verify with the real TOTP code -> access token, challenge consumed", async () => {
		const code = await currentTotpCode();
		const res = await app.request("/api/auth/mfa/verify", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ mfa_challenge: challenge, code }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { access_token: string };
		expect(body.access_token).toBeTruthy();

		// Single-use: the same challenge cannot be verified twice.
		const replay = await app.request("/api/auth/mfa/verify", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ mfa_challenge: challenge, code }),
		});
		expect(replay.status).toBe(400);
	});

	test("POST /mfa/verify with a recovery code works once, then is rejected on reuse", async () => {
		const loginRes = await login(userEmail, TEST_PASSWORD);
		const { mfa_challenge } = (await loginRes.json()) as {
			mfa_challenge: string;
		};

		const rc = recoveryCodes[0] as string;
		const res = await app.request("/api/auth/mfa/verify", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ mfa_challenge, code: rc }),
		});
		expect(res.status).toBe(200);

		const loginRes2 = await login(userEmail, TEST_PASSWORD);
		const { mfa_challenge: challenge2 } = (await loginRes2.json()) as {
			mfa_challenge: string;
		};
		const reuse = await app.request("/api/auth/mfa/verify", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ mfa_challenge: challenge2, code: rc }),
		});
		expect(reuse.status).toBe(401);
	});

	test("POST /mfa/disable with wrong password -> 401", async () => {
		const res = await app.request("/api/auth/mfa/disable", {
			method: "POST",
			headers: authHeaders(token),
			body: JSON.stringify({ password: "not-the-password" }),
		});
		expect(res.status).toBe(401);
	});

	test("POST /mfa/disable with the correct password -> 204, login no longer challenges", async () => {
		const res = await app.request("/api/auth/mfa/disable", {
			method: "POST",
			headers: authHeaders(token),
			body: JSON.stringify({ password: TEST_PASSWORD }),
		});
		expect(res.status).toBe(204);

		const loginRes = await login(userEmail, TEST_PASSWORD);
		expect(loginRes.status).toBe(200);
		const body = (await loginRes.json()) as { access_token: string };
		expect(body.access_token).toBeTruthy();
		expect((body as Record<string, unknown>).mfa_required).toBeUndefined();
		expect(await getMfaEnabled(body.access_token)).toBe(false);
	});
});

afterAll(async () => {
	const { prisma } = await import("../../src/database");
	if (userId) {
		// Cascades user_mfa / user_mfa_recovery_codes / mfa_challenges via FK ON DELETE CASCADE.
		await prisma.users.delete({ where: { id: userId } }).catch(() => {});
	}
});
