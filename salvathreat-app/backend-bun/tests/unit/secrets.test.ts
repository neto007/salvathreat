/**
 * Regression test for the base64url padding bug found and fixed in
 * `auth/secrets.ts` (docs/bun-migration-findings.md #23): Node's
 * `Buffer#toString("base64url")` drops padding, but Python's Fernet
 * requires it on decode. Covers the round-trip at plaintext lengths that
 * land on every padding remainder (0/1/2/3 missing `=`).
 */
import { describe, expect, test } from "bun:test";
import {
	decryptSecret,
	encryptSecret,
	InvalidToken,
} from "../../src/auth/secrets";

describe("Fernet round-trip at various plaintext lengths (padding coverage)", () => {
	for (const len of [1, 2, 3, 4, 5, 6, 7, 8, 20, 33]) {
		test(`length ${len}`, () => {
			const plain = "x".repeat(len);
			const token = encryptSecret(plain);
			expect(decryptSecret(token)).toBe(plain);
		});
	}
});

test("encrypted token is always base64url-padded to a multiple of 4 (Python requires this to decode)", () => {
	for (const len of [1, 2, 3, 4, 5, 6, 7, 8, 20, 33]) {
		const token = encryptSecret("x".repeat(len));
		expect(token.length % 4).toBe(0);
	}
});

test("garbage input raises InvalidToken", () => {
	expect(() => decryptSecret("not-a-real-fernet-token")).toThrow(InvalidToken);
});
