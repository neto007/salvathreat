/**
 * Port of the token shape guaranteed by `backend/app/auth/jwt.py`.
 * Cross-backend interop (a token minted by Python validating here and vice
 * versa) was verified live against the running Python container — see
 * docs/bun-migration-plan.md and the Fase 1 report; not repeated here since
 * that requires the other backend's process, not just its code.
 */
import { describe, expect, test } from "bun:test";
import {
	createAccessToken,
	decodeAccessToken,
	InvalidToken,
} from "../../src/auth/jwt";

describe("createAccessToken / decodeAccessToken round-trip", () => {
	test("encodes sub and decodes it back", async () => {
		const token = await createAccessToken({ sub: "42" });
		const payload = await decodeAccessToken(token);
		expect(payload.sub).toBe("42");
		expect(typeof payload.exp).toBe("number");
	});

	test("rejects a garbage token", async () => {
		await expect(decodeAccessToken("not.a.jwt")).rejects.toThrow(InvalidToken);
	});

	test("rejects an expired token", async () => {
		const token = await createAccessToken({ sub: "1" }, -1); // already expired
		await expect(decodeAccessToken(token)).rejects.toThrow(InvalidToken);
	});
});
