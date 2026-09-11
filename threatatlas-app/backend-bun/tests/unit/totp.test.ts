/**
 * Pure unit tests for ../../src/auth/totp.ts — no database, no HTTP.
 *
 * `hotpCode` isn't exported (it's the private core `totpCode`/`verifyTotp`
 * build on), so the RFC 4226 Appendix D vectors are checked indirectly
 * through `verifyTotp` by forging a step's code from the same construction
 * and confirming acceptance — same guarantee, since a wrong dynamic
 * truncation or counter encoding would make every one of these fail.
 */

import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
	generateRecoveryCode,
	generateTotpSecret,
	totpAuthUrl,
	verifyTotp,
} from "../../src/auth/totp";

/** RFC 4226 Appendix D's ASCII test secret, base32-encoded (the format this module's functions expect). */
const RFC4226_SECRET_ASCII = "12345678901234567890";

function base32Encode(buf: Buffer): string {
	const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
	let bits = 0;
	let value = 0;
	let out = "";
	for (const byte of buf) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += ALPHABET[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
	return out;
}

/** RFC 4226 Appendix D reference HOTP implementation, independent of ../../src/auth/totp.ts, to cross-check against. */
function referenceHotp(
	secretAscii: string,
	counter: number,
	digits: number,
): string {
	const buf = Buffer.alloc(8);
	buf.writeBigUInt64BE(BigInt(counter));
	const mac = createHmac("sha1", Buffer.from(secretAscii, "ascii"))
		.update(buf)
		.digest();
	const offset = mac[mac.length - 1]! & 0x0f;
	const binCode =
		((mac[offset]! & 0x7f) << 24) |
		((mac[offset + 1]! & 0xff) << 16) |
		((mac[offset + 2]! & 0xff) << 8) |
		(mac[offset + 3]! & 0xff);
	return String(binCode % 10 ** digits).padStart(digits, "0");
}

describe("totp", () => {
	test("reference HOTP implementation matches RFC 4226 Appendix D vectors (sanity check for the cross-check below)", () => {
		const expected8Digit = [
			"84755224",
			"94287082",
			"37359152",
			"26969429",
			"40338314",
			"68254676",
			"18287922",
			"82162583",
			"73399871",
			"45520489",
		];
		for (let i = 0; i < 10; i++) {
			expect(referenceHotp(RFC4226_SECRET_ASCII, i, 8)).toBe(
				expected8Digit[i]!,
			);
		}
	});

	test("verifyTotp accepts a code generated the same way (RFC 6238 = HOTP at counter = now/period)", () => {
		const secret = base32Encode(Buffer.from(RFC4226_SECRET_ASCII, "ascii"));
		const now = new Date();
		const step = Math.floor(now.getTime() / 1000 / 30);
		const code = referenceHotp(RFC4226_SECRET_ASCII, step, 6);

		const result = verifyTotp(secret, code, now, 0n);
		expect(result.ok).toBe(true);
	});

	test("verifyTotp rejects a code that does not match any of the ±1 step window", () => {
		const secret = generateTotpSecret();
		const result = verifyTotp(secret, "000000", new Date(), 0n);
		// Astronomically unlikely to collide (1-in-a-million per checked step);
		// a false failure here would indicate a real bug, not bad luck.
		expect(result.ok).toBe(false);
	});

	test("verifyTotp enforces the replay guard: the same step is rejected once already recorded as used", () => {
		const secret = base32Encode(Buffer.from(RFC4226_SECRET_ASCII, "ascii"));
		const now = new Date();
		const step = Math.floor(now.getTime() / 1000 / 30);
		const code = referenceHotp(RFC4226_SECRET_ASCII, step, 6);

		const first = verifyTotp(secret, code, now, 0n);
		expect(first.ok).toBe(true);
		if (!first.ok) throw new Error("unreachable");

		const replay = verifyTotp(secret, code, now, first.step);
		expect(replay.ok).toBe(false);
	});

	test("generateTotpSecret returns a 32-character base32 string (160 bits)", () => {
		const secret = generateTotpSecret();
		expect(secret).toMatch(/^[A-Z2-7]{32}$/);
	});

	test("generateRecoveryCode returns an 8-char base32 code split with a hyphen", () => {
		const code = generateRecoveryCode();
		expect(code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
	});

	test("totpAuthUrl produces a valid otpauth:// URI with the expected params", () => {
		const url = totpAuthUrl("user@example.com", "ABCDEFGHIJKLMNOP");
		expect(url).toStartWith("otpauth://totp/ThreatAtlas:user%40example.com?");
		expect(url).toContain("secret=ABCDEFGHIJKLMNOP");
		expect(url).toContain("algorithm=SHA1");
		expect(url).toContain("digits=6");
		expect(url).toContain("period=30");
	});
});
