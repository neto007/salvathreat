/**
 * Port of `backend/tests/test_search.py`'s scenarios: short-query short
 * circuit, cross-entity search (products/diagrams/KB threats/KB
 * mitigations), and per-user access scoping.
 *
 * Mounts a throwaway Hono instance with just `searchRouter` (src/main.ts is
 * wired up by the coordinating session). Creates its own product/diagram/
 * users; cleans them up in `afterAll`. Reads (never writes) the KB seed data
 * (`threats`/`mitigations` with `is_custom=false`), which is shared,
 * read-only reference data across all agents' concurrent tests.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessToken } from "../../src/auth/jwt";
import { prisma } from "../../src/database";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { searchRouter } from "../../src/routers/search";

const app = new Hono<AppEnv>();
app.onError(errorHandler);
app.route("/api/search", searchRouter);

const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;

let ownerId: number;
let ownerToken: string;
let strangerId: number;
let strangerToken: string;
let productId: number;
let diagramId: number;

const PRODUCT_NAME = `zzz-search-product-${suffix}`;
const DIAGRAM_NAME = `zzz-search-diagram-${suffix}`;

beforeAll(async () => {
	const owner = await prisma.users.create({
		data: {
			email: `search-owner-${suffix}@test.local`,
			username: `search-owner-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	ownerId = owner.id;
	ownerToken = await createAccessToken({ sub: String(owner.id) });

	const stranger = await prisma.users.create({
		data: {
			email: `search-stranger-${suffix}@test.local`,
			username: `search-stranger-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	strangerId = stranger.id;
	strangerToken = await createAccessToken({ sub: String(stranger.id) });

	const product = await prisma.products.create({
		data: {
			name: PRODUCT_NAME,
			description: "fixture product for search router tests",
			user_id: ownerId,
			is_public: false,
		},
	});
	productId = product.id;

	const diagram = await prisma.diagrams.create({
		data: { product_id: productId, name: DIAGRAM_NAME },
	});
	diagramId = diagram.id;
});

afterAll(async () => {
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
	await prisma.users.deleteMany({
		where: { id: { in: [ownerId, strangerId] } },
	});
	await prisma.$disconnect();
});

test("requires auth", async () => {
	const res = await app.request("/api/search?q=ab");
	expect(res.status).toBe(401);
});

describe("short-query short circuit", () => {
	for (const q of ["", "a", "  a  "]) {
		test(`q=${JSON.stringify(q)} -> all-empty without touching the DB`, async () => {
			const res = await app.request(`/api/search?q=${encodeURIComponent(q)}`, {
				headers: { authorization: `Bearer ${ownerToken}` },
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				products: [],
				diagrams: [],
				threats: [],
				mitigations: [],
			});
		});
	}

	test("missing q defaults to '' -> empty", async () => {
		const res = await app.request("/api/search", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			products: [],
			diagrams: [],
			threats: [],
			mitigations: [],
		});
	});

	test("`limit` is validated but never actually used (ported quirk)", async () => {
		const res = await app.request("/api/search?q=ab&limit=abc", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "int_parsing",
					loc: ["query", "limit"],
					msg: "Input should be a valid integer, unable to parse string as an integer",
					input: "abc",
				},
			],
		});
	});
});

describe("cross-entity search + access scoping", () => {
	test("owner finds their own private product and its diagram", async () => {
		const res = await app.request(
			`/api/search?q=${encodeURIComponent("zzz-search-")}`,
			{
				headers: { authorization: `Bearer ${ownerToken}` },
			},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			products: {
				id: number;
				name: string;
				description: string | null;
				type: string;
			}[];
			diagrams: {
				id: number;
				name: string;
				product_id: number;
				product_name: string;
				type: string;
			}[];
		};
		expect(body.products).toEqual([
			{
				id: productId,
				name: PRODUCT_NAME,
				description: "fixture product for search router tests",
				type: "product",
			},
		]);
		expect(body.diagrams).toEqual([
			{
				id: diagramId,
				name: DIAGRAM_NAME,
				product_id: productId,
				product_name: PRODUCT_NAME,
				type: "diagram",
			},
		]);
	});

	test("stranger (no access to private product) sees neither", async () => {
		const res = await app.request(
			`/api/search?q=${encodeURIComponent("zzz-search-")}`,
			{
				headers: { authorization: `Bearer ${strangerToken}` },
			},
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			products: [],
			diagrams: [],
			threats: [],
			mitigations: [],
		});
	});

	test("matches non-custom KB threats across frameworks (case-insensitive)", async () => {
		const res = await app.request("/api/search?q=PHISHING", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			threats: {
				id: number;
				name: string;
				category: string | null;
				framework_name: string;
				type: string;
			}[];
		};
		expect(body.threats).toContainEqual({
			id: 1,
			name: "Credential Theft via Phishing",
			category: "Spoofing",
			framework_name: "STRIDE",
			type: "threat",
		});
		expect(body.threats.length).toBe(3);
	});

	test("matches non-custom KB mitigations (case-insensitive)", async () => {
		const res = await app.request("/api/search?q=multi-factor", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			mitigations: {
				id: number;
				name: string;
				category: string | null;
				type: string;
			}[];
		};
		expect(body.mitigations).toContainEqual({
			id: 1,
			name: "Multi-Factor Authentication (MFA)",
			category: "Spoofing",
			type: "mitigation",
		});
		expect(body.mitigations.length).toBe(2);
	});
});
