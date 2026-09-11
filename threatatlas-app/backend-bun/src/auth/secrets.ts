/**
 * Port of `backend/app/auth/secrets.py`.
 *
 * Symmetric encryption for secrets stored at rest (OIDC `client_secret`,
 * LDAP `bind_password`). Derives a Fernet key from the application
 * `SECRET_KEY` — same deployment can decrypt what it encrypted across
 * restarts; rotating `SECRET_KEY` invalidates existing ciphertexts.
 *
 * NOTE: this is the SHA-256 key-derivation variant, NOT the PBKDF2 variant
 * used for AI provider keys (`backend/app/ai/encryption.py`) — see
 * docs/bun-migration-plan.md's secrets-derivation row. Do not reuse this
 * module for AI provider secrets, and do not fold the two together without
 * a deliberate cross-cutting change to both backends.
 *
 * Implements the Fernet spec (https://github.com/fernet/spec) directly with
 * `node:crypto` so it round-trips byte-for-byte with Python's
 * `cryptography.fernet.Fernet`:
 *
 *   token = base64url( 0x80 | 8-byte-BE-timestamp | 16-byte-IV |
 *                       AES-128-CBC(ciphertext) | 32-byte-HMAC-SHA256 )
 *
 * The 32-byte Fernet key splits into two 16-byte halves: the first 16 bytes
 * sign (HMAC), the last 16 bytes encrypt (AES-128-CBC).
 */
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import { settings } from "../config";

const VERSION = 0x80;

function fernetKey(): Buffer {
	const digest = createHash("sha256")
		.update(settings.secretKey, "utf-8")
		.digest();
	// Python: base64.urlsafe_b64encode(sha256_digest) — a 32-byte digest
	// re-encoded as a 44-char base64url Fernet key, then Fernet itself
	// base64url-decodes it back to 32 raw bytes. Net effect: the 32-byte
	// SHA-256 digest IS the raw key material, split in half below.
	return digest;
}

function signingKey(key: Buffer): Buffer {
	return key.subarray(0, 16);
}

function encryptionKey(key: Buffer): Buffer {
	return key.subarray(16, 32);
}

/**
 * Node's `Buffer#toString("base64url")` never emits `=` padding, but
 * Python's `base64.urlsafe_b64encode` (what Fernet actually calls) always
 * pads to a multiple of 4 — and `base64.urlsafe_b64decode` REJECTS
 * unpadded input ("Incorrect padding"). Without re-padding here, every
 * secret this backend encrypts fails to decrypt in the Python backend —
 * a real one-way interop break found live during the Jira integration
 * port (bun-test encrypted a value, the Python container's own Fernet
 * refused to read it back). Node's decoder is lenient about missing
 * padding, so decode doesn't need the reverse fix — only encode does.
 */
function b64urlEncode(buf: Buffer): string {
	const unpadded = buf.toString("base64url");
	const padLength = (4 - (unpadded.length % 4)) % 4;
	return unpadded + "=".repeat(padLength);
}

function b64urlDecode(str: string): Buffer {
	return Buffer.from(str, "base64url");
}

export class InvalidToken extends Error {}

export function encryptSecret(plaintext: string): string {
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

export function decryptSecret(ciphertext: string): string {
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
		throw new InvalidToken(
			"Failed to decrypt secret — SECRET_KEY may have been rotated. " +
				"Re-enter the secret via the admin UI.",
		);
	}
}
