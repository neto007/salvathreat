/**
 * Port of `backend/app/ai/encryption.py`.
 *
 * Fernet symmetric encryption for AI provider API keys — and, as it turns
 * out, for JIRA integration tokens too: `backend/app/routers/integrations.py`
 * imports `encrypt_api_key`/`decrypt_api_key` from this exact module, NOT
 * from `app/auth/secrets.py` (the SHA-256-keyed variant used for OIDC
 * `client_secret`/LDAP `bind_password`). Verified live against the shared
 * DB (see docs/bun-migration-findings.md) — do not assume Jira uses the
 * `auth/secrets.ts` scheme; it doesn't.
 *
 * The Fernet key is derived from the application `SECRET_KEY` using
 * PBKDF2HMAC-SHA256 (100_000 iterations, 32-byte output), with the salt
 * itself deterministically derived as `sha256(SECRET_KEY)[:16]` — no
 * additional environment variable required, matching the Python source
 * byte-for-byte (`app/ai/encryption.py::_get_fernet`).
 *
 * Implements the Fernet spec (https://github.com/fernet/spec) directly with
 * `node:crypto`, same approach as `auth/secrets.ts`, but with one fix that
 * module doesn't have: base64url output here is re-padded with `=` to match
 * `cryptography`'s `Fernet.encrypt()` output exactly. Node's
 * `Buffer#toString("base64url")` strips padding; Python's
 * `base64.urlsafe_b64encode` does not. Without re-padding, a token encrypted
 * by Bun fails to decrypt in the Python backend (`binascii.Error: Incorrect
 * padding`) even though Bun can still decrypt Python-produced tokens fine
 * (decoding is padding-tolerant either way — only encoding needs the fix).
 * Round-trip verified both directions against the live Python backend
 * (see finding logged in docs/bun-migration-findings.md).
 */
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	pbkdf2Sync,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import { settings } from "../config";

const VERSION = 0x80;
const PBKDF2_ITERATIONS = 100_000;

function fernetKey(): Buffer {
	const secret = Buffer.from(settings.secretKey, "utf-8");
	// Deterministic salt derived from secret — no extra env var needed,
	// matching `hashlib.sha256(secret).digest()[:16]`.
	const salt = createHash("sha256").update(secret).digest().subarray(0, 16);
	// Python: `base64.urlsafe_b64encode(kdf.derive(secret))` then `Fernet(key)`
	// base64url-decodes it straight back to the raw 32-byte digest — the
	// encode/decode round trip is a no-op, so the derived bytes ARE the key.
	return pbkdf2Sync(secret, salt, PBKDF2_ITERATIONS, 32, "sha256");
}

function signingKey(key: Buffer): Buffer {
	return key.subarray(0, 16);
}

function encryptionKey(key: Buffer): Buffer {
	return key.subarray(16, 32);
}

/** Node's base64url encoding strips padding; Python's Fernet tokens keep it. */
function b64urlEncode(buf: Buffer): string {
	const raw = buf.toString("base64url");
	const padLen = (4 - (raw.length % 4)) % 4;
	return raw + "=".repeat(padLen);
}

function b64urlDecode(str: string): Buffer {
	return Buffer.from(str, "base64url");
}

export class InvalidToken extends Error {}

export function encryptApiKey(plaintext: string): string {
	const key = fernetKey();
	const iv = randomBytes(16);
	const timestamp = Buffer.alloc(8);
	timestamp.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));

	const cipher = createCipheriv("aes-128-cbc", encryptionKey(key), iv);
	const ciphertext = Buffer.concat([
		cipher.update(plaintext, "utf-8"),
		cipher.final(),
	]);

	const versionByte = Buffer.from([VERSION]);
	const payload = Buffer.concat([versionByte, timestamp, iv, ciphertext]);
	const hmac = createHmac("sha256", signingKey(key)).update(payload).digest();

	return b64urlEncode(Buffer.concat([payload, hmac]));
}

export function decryptApiKey(ciphertext: string): string {
	const key = fernetKey();
	let raw: Buffer;
	try {
		raw = b64urlDecode(ciphertext);
	} catch {
		throw new InvalidToken("Invalid Fernet token");
	}

	if (raw.length < 1 + 8 + 16 + 32 || raw[0] !== VERSION) {
		throw new InvalidToken("Invalid Fernet token");
	}

	const payload = raw.subarray(0, raw.length - 32);
	const hmac = raw.subarray(raw.length - 32);
	const expectedHmac = createHmac("sha256", signingKey(key))
		.update(payload)
		.digest();
	if (
		hmac.length !== expectedHmac.length ||
		!timingSafeEqual(hmac, expectedHmac)
	) {
		throw new InvalidToken("Invalid Fernet token");
	}

	const iv = payload.subarray(9, 25);
	const encrypted = payload.subarray(25);

	try {
		const decipher = createDecipheriv("aes-128-cbc", encryptionKey(key), iv);
		const decrypted = Buffer.concat([
			decipher.update(encrypted),
			decipher.final(),
		]);
		return decrypted.toString("utf-8");
	} catch {
		throw new InvalidToken("Invalid Fernet token");
	}
}

/** Port of `mask_api_key` — display-safe masked version, e.g. 'sk-abc...****'. */
export function maskApiKey(plaintext: string): string {
	if (plaintext.length <= 8) return "****";
	return `${plaintext.slice(0, 6)}...****`;
}
