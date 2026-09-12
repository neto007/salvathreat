/**
 * TOTP (RFC 6238), hand-implemented rather than pulled in from a library —
 * same call this codebase already made for Fernet in `./secrets.ts`. The
 * algorithm is HMAC-SHA1 of a time-derived counter plus dynamic truncation
 * (RFC 4226 §5.3, which TOTP layers a clock on top of): about 30 lines,
 * entirely from Node's `node:crypto`, with a canonical published test
 * vector to check an implementation against (RFC 4226 Appendix D — see
 * `backend-bun/tests/unit/totp.test.ts`).
 *
 * Bun-only addition (no Python equivalent to port — this repo's original
 * backend has no MFA). Modeled on the reference platform's Go
 * implementation (`cmd/identity/main.go`), ported line-for-line where the
 * two languages' crypto primitives line up.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** 160 bits — RFC 4226's own recommended minimum key length, and the size every common authenticator app expects. */
const TOTP_SECRET_BYTES = 20;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Base32-encode (RFC 4648, no padding) — the format every authenticator app's manual-entry field and otpauth:// URI expect. */
function base32Encode(buf: Buffer): string {
	let bits = 0;
	let value = 0;
	let output = "";
	for (const byte of buf) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) {
		output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
	}
	return output;
}

function base32Decode(str: string): Buffer {
	const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, "");
	let bits = 0;
	let value = 0;
	const bytes: number[] = [];
	for (const char of clean) {
		const idx = BASE32_ALPHABET.indexOf(char);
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

/** Returns a fresh random shared secret, base32-encoded for storage and setup-flow display. */
export function generateTotpSecret(): string {
	return base32Encode(randomBytes(TOTP_SECRET_BYTES));
}

/**
 * HOTP(K, C) (RFC 4226): HMAC-SHA1 of the 8-byte big-endian counter, keyed
 * by the shared secret, dynamically truncated to `digits` decimal digits.
 * TOTP (RFC 6238) is HOTP with counter = floor(unixtime / period).
 */
function hotpCode(secret: Buffer, counter: bigint, digits: number): string {
	const counterBuf = Buffer.alloc(8);
	counterBuf.writeBigUInt64BE(counter);
	const mac = createHmac("sha1", secret).update(counterBuf).digest();

	// Dynamic truncation (RFC 4226 §5.3): the low 4 bits of the last byte
	// select a 4-byte window elsewhere in the HMAC output, and the top bit
	// of THAT window is masked off (0x7fffffff) so the result is always
	// non-negative — skipping that mask is the single most common way to
	// get a spec-compliant-LOOKING HOTP implementation that nonetheless
	// disagrees with every real authenticator app on roughly half of all
	// codes.
	const offset = mac[mac.length - 1]! & 0x0f;
	const binCode =
		((mac[offset]! & 0x7f) << 24) |
		((mac[offset + 1]! & 0xff) << 16) |
		((mac[offset + 2]! & 0xff) << 8) |
		(mac[offset + 3]! & 0xff);

	const mod = 10 ** digits;
	return String(binCode % mod).padStart(digits, "0");
}

function totpStep(t: Date): bigint {
	return BigInt(Math.floor(t.getTime() / 1000 / TOTP_PERIOD_SECONDS));
}

/**
 * Checks `code` against `secretBase32`, tolerating ±1 time-step of clock
 * skew (a real phone's clock routinely drifts by a few seconds).
 * `lastUsedStep` is the replay guard: a code is accepted only if its own
 * time-step is STRICTLY GREATER than the last one this user successfully
 * redeemed. Returns the matched step (to persist as the new
 * `lastUsedStep`) rather than mutating anything, so it stays a pure
 * function a unit test can call directly.
 */
export function verifyTotp(
	secretBase32: string,
	code: string,
	now: Date,
	lastUsedStep: bigint,
): { step: bigint; ok: true } | { ok: false } {
	const secret = base32Decode(secretBase32);
	const currentStep = totpStep(now);
	for (const skew of [0n, -1n, 1n]) {
		const step = currentStep + skew;
		if (step <= lastUsedStep) continue;
		const want = hotpCode(secret, step, TOTP_DIGITS);
		const wantBuf = Buffer.from(want, "utf-8");
		const gotBuf = Buffer.from(code, "utf-8");
		if (wantBuf.length === gotBuf.length && timingSafeEqual(wantBuf, gotBuf)) {
			return { step, ok: true };
		}
	}
	return { ok: false };
}

export function totpAuthUrl(email: string, secret: string): string {
	const params = new URLSearchParams({
		secret,
		issuer: "SalvaThreat",
		algorithm: "SHA1",
		digits: String(TOTP_DIGITS),
		period: String(TOTP_PERIOD_SECONDS),
	});
	return `otpauth://totp/SalvaThreat:${encodeURIComponent(email)}?${params.toString()}`;
}

/**
 * One single-use MFA recovery code: 8 base32 characters (40 bits of
 * entropy — the same alphabet as `generateTotpSecret`, which excludes
 * digits/letters that are already never confused with an authenticator
 * code, like 0/O and 1/I/L) formatted with a hyphen purely for
 * readability when copying it down.
 */
export function generateRecoveryCode(): string {
	const raw = base32Encode(randomBytes(5));
	return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}
