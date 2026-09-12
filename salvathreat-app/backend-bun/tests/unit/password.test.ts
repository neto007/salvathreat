/**
 * Confirms `Bun.password` can verify a real bcrypt hash produced by Python's
 * `bcrypt` package. Hash below was read live from `users.hashed_password`
 * for `admin@acme.com` on the shared Postgres database — not fabricated.
 */
import { describe, expect, test } from "bun:test";
import { getPasswordHash, verifyPassword } from "../../src/auth/password";

const REAL_PYTHON_HASH =
	"$2b$12$2XyL.cXAztDr9zHr/buwue/gmeN5cpyI0OnDMYzObJLED5NGAumLy";

describe("verifyPassword against a real Python-generated bcrypt hash", () => {
	test("correct password verifies", async () => {
		expect(await verifyPassword("Admin@1234", REAL_PYTHON_HASH)).toBe(true);
	});

	test("wrong password fails", async () => {
		expect(await verifyPassword("wrong", REAL_PYTHON_HASH)).toBe(false);
	});
});

test("getPasswordHash produces a hash Bun itself can verify", async () => {
	const hash = await getPasswordHash("Some$trongPass1");
	expect(hash.startsWith("$2b$")).toBe(true);
	expect(await verifyPassword("Some$trongPass1", hash)).toBe(true);
});
