/** Port of the `User.effective_role` property behavior in `backend/app/models/user.py`. */
import { describe, expect, test } from "bun:test";
import { computeEffectiveRole } from "../../src/auth/types";

describe("computeEffectiveRole", () => {
	test("no groups: direct role wins", () => {
		expect(computeEffectiveRole("standard", [])).toBe("standard");
	});

	test("a group role more permissive than the direct role wins", () => {
		expect(computeEffectiveRole("read_only", ["admin"])).toBe("admin");
	});

	test("the direct role stays if more permissive than every group role", () => {
		expect(computeEffectiveRole("admin", ["read_only", "standard"])).toBe(
			"admin",
		);
	});

	test("takes the max across several group roles", () => {
		expect(computeEffectiveRole("read_only", ["read_only", "standard"])).toBe(
			"standard",
		);
	});
});
