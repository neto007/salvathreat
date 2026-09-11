/**
 * Port of `backend/tests/test_attack.py`'s scenarios (catalog browsing +
 * threat<->technique mapping CRUD + permission gating), against the real
 * Hono app (a throwaway instance, per docs/bun-migration-plan.md — src/main.ts
 * is wired up by the coordinating session, not here) and the actual shared
 * Postgres database used by the Python backend.
 *
 * Creates its own product/diagram/model/diagram_threat/users; cleans them up
 * in `afterAll`. Never touches rows it didn't create — the KB catalog
 * (frameworks/threats) is read-only seed data shared with other agents'
 * concurrent tests.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessToken } from "../../src/auth/jwt";
import { prisma } from "../../src/database";
import { errorHandler } from "../../src/errors";
import type { AppEnv } from "../../src/hono-env";
import { attackRouter } from "../../src/routers/attack";

const app = new Hono<AppEnv>();
app.onError(errorHandler);
app.route("/api/attack", attackRouter);

const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;

let ownerId: number;
let ownerToken: string;
let strangerId: number;
let strangerToken: string;
let viewerCollabId: number;
let viewerCollabToken: string;
let readOnlyStrangerId: number;
let readOnlyStrangerToken: string;

let productId: number;
let diagramId: number;
let modelId: number;
let diagramThreatId: number;

beforeAll(async () => {
	const owner = await prisma.users.create({
		data: {
			email: `attack-owner-${suffix}@test.local`,
			username: `attack-owner-${suffix}`,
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
			email: `attack-stranger-${suffix}@test.local`,
			username: `attack-stranger-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	strangerId = stranger.id;
	strangerToken = await createAccessToken({ sub: String(stranger.id) });

	const viewerCollab = await prisma.users.create({
		data: {
			email: `attack-viewer-${suffix}@test.local`,
			username: `attack-viewer-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	viewerCollabId = viewerCollab.id;
	viewerCollabToken = await createAccessToken({ sub: String(viewerCollab.id) });

	const readOnlyStranger = await prisma.users.create({
		data: {
			email: `attack-readonly-${suffix}@test.local`,
			username: `attack-readonly-${suffix}`,
			hashed_password: null,
			is_active: true,
			is_superuser: false,
			role: "read_only",
		},
	});
	readOnlyStrangerId = readOnlyStranger.id;
	readOnlyStrangerToken = await createAccessToken({
		sub: String(readOnlyStranger.id),
	});

	const product = await prisma.products.create({
		data: {
			name: `attack-test-product-${suffix}`,
			user_id: ownerId,
			is_public: false,
		},
	});
	productId = product.id;

	await prisma.product_collaborators.create({
		data: {
			product_id: productId,
			user_id: viewerCollabId,
			role: "viewer",
			added_by: ownerId,
		},
	});

	const diagram = await prisma.diagrams.create({
		data: { product_id: productId, name: `attack-test-diagram-${suffix}` },
	});
	diagramId = diagram.id;

	const model = await prisma.models.create({
		data: {
			diagram_id: diagramId,
			framework_id: 1,
			name: "attack-test-model",
			created_by: ownerId,
		},
	});
	modelId = model.id;

	const diagramThreat = await prisma.diagram_threats.create({
		data: {
			diagram_id: diagramId,
			threat_id: 1,
			element_id: "node-1",
			element_type: "process",
			status: "open",
			model_id: modelId,
		},
	});
	diagramThreatId = diagramThreat.id;
});

afterAll(async () => {
	await prisma.diagram_threat_attack_techniques.deleteMany({
		where: { diagram_threat_id: diagramThreatId },
	});
	await prisma.diagram_threats
		.delete({ where: { id: diagramThreatId } })
		.catch(() => {});
	await prisma.models.delete({ where: { id: modelId } }).catch(() => {});
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.product_collaborators.deleteMany({
		where: { product_id: productId },
	});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
	await prisma.users.deleteMany({
		where: {
			id: { in: [ownerId, strangerId, viewerCollabId, readOnlyStrangerId] },
		},
	});
	await prisma.$disconnect();
});

describe("GET /api/attack/techniques (static catalog)", () => {
	test("lists the full bundled catalog (24 techniques)", async () => {
		const res = await app.request("/api/attack/techniques", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as unknown[];
		expect(body.length).toBe(24);
	});

	test("q filters on id/name/description", async () => {
		const res = await app.request("/api/attack/techniques?q=brute", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		const body = (await res.json()) as { technique_id: string }[];
		expect(body).toEqual([
			expect.objectContaining({ technique_id: "T1110", name: "Brute Force" }),
		]);
	});

	test("tactic filters case-insensitively", async () => {
		const res = await app.request("/api/attack/techniques?tactic=impact", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		const body = (await res.json()) as { tactic: string }[];
		expect(body.length).toBe(6);
		for (const t of body) expect(t.tactic).toBe("Impact");
	});

	test("requires auth", async () => {
		const res = await app.request("/api/attack/techniques");
		expect(res.status).toBe(401);
	});
});

describe("GET /api/attack/tactics", () => {
	test("distinct tactics in first-seen order", async () => {
		const res = await app.request("/api/attack/tactics", {
			headers: { authorization: `Bearer ${ownerToken}` },
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([
			"Initial Access",
			"Defense Evasion",
			"Credential Access",
			"Execution",
			"Persistence",
			"Privilege Escalation",
			"Impact",
			"Collection",
			"Exfiltration",
			"Command and Control",
		]);
	});
});

describe("diagram-threat <-> technique mappings", () => {
	test("GET on a nonexistent diagram threat -> 404", async () => {
		const res = await app.request(
			"/api/attack/diagram-threats/999999999/techniques",
			{
				headers: { authorization: `Bearer ${ownerToken}` },
			},
		);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: "Diagram threat not found" });
	});

	test("non-numeric diagram_threat_id -> 422 (FastAPI int path parity)", async () => {
		const res = await app.request(
			"/api/attack/diagram-threats/abc/techniques",
			{
				headers: { authorization: `Bearer ${ownerToken}` },
			},
		);
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "int_parsing",
					loc: ["path", "diagram_threat_id"],
					msg: "Input should be a valid integer, unable to parse string as an integer",
					input: "abc",
				},
			],
		});
	});

	test("stranger (no access to private product) -> 403 on GET", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				headers: { authorization: `Bearer ${strangerToken}` },
			},
		);
		expect(res.status).toBe(403);
	});

	test("empty mapping list initially", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				headers: { authorization: `Bearer ${ownerToken}` },
			},
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	test("read_only user cannot attach (requireStandardOrAdmin)", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${readOnlyStrangerToken}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ technique_id: "T1190" }),
			},
		);
		expect(res.status).toBe(403);
	});

	test("viewer collaborator can access but not edit -> 403 on POST", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${viewerCollabToken}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ technique_id: "T1190" }),
			},
		);
		expect(res.status).toBe(403);

		const getRes = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				headers: { authorization: `Bearer ${viewerCollabToken}` },
			},
		);
		expect(getRes.status).toBe(200);
	});

	test("missing technique_id body -> 422 (beats 403/404 from inside the handler)", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/999999999/techniques`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${readOnlyStrangerToken}`,
					"content-type": "application/json",
				},
				body: "{}",
			},
		);
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			detail: [
				{
					type: "missing",
					loc: ["body", "technique_id"],
					msg: "Field required",
					input: {},
				},
			],
		});
	});

	test("unknown technique_id -> 400", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${ownerToken}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ technique_id: "bogus" }),
			},
		);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			detail: "Unknown ATT&CK technique 'bogus'",
		});
	});

	test("owner attaches a valid technique -> 201 with catalog payload", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${ownerToken}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ technique_id: "T1190" }),
			},
		);
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			technique_id: "T1190",
			name: "Exploit Public-Facing Application",
			tactic: "Initial Access",
			url: "https://attack.mitre.org/techniques/T1190/",
			description:
				"Adversaries exploit a weakness in an Internet-facing host or system to gain access.",
		});

		const links = await prisma.diagram_threat_attack_techniques.findMany({
			where: { diagram_threat_id: diagramThreatId },
		});
		expect(links.length).toBe(1);
	});

	test("attaching again is idempotent (still 201, no duplicate row)", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${ownerToken}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ technique_id: "T1190" }),
			},
		);
		expect(res.status).toBe(201);

		const links = await prisma.diagram_threat_attack_techniques.findMany({
			where: { diagram_threat_id: diagramThreatId },
		});
		expect(links.length).toBe(1);
	});

	test("technique_id is trimmed before lookup", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${ownerToken}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ technique_id: "  T1133  " }),
			},
		);
		expect(res.status).toBe(201);
		const body = (await res.json()) as { technique_id: string };
		expect(body.technique_id).toBe("T1133");
	});

	test("GET now lists both attached techniques", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques`,
			{
				headers: { authorization: `Bearer ${ownerToken}` },
			},
		);
		const body = (await res.json()) as { technique_id: string }[];
		expect(body.map((t) => t.technique_id).sort()).toEqual(["T1133", "T1190"]);
	});

	test("read_only user cannot detach", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques/T1190`,
			{
				method: "DELETE",
				headers: { authorization: `Bearer ${readOnlyStrangerToken}` },
			},
		);
		expect(res.status).toBe(403);
	});

	test("owner detaches a technique -> 204", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques/T1190`,
			{ method: "DELETE", headers: { authorization: `Bearer ${ownerToken}` } },
		);
		expect(res.status).toBe(204);

		const links = await prisma.diagram_threat_attack_techniques.findMany({
			where: { diagram_threat_id: diagramThreatId },
		});
		expect(links.map((l) => l.technique_id)).toEqual(["T1133"]);
	});

	test("detaching an already-absent mapping is a no-op 204 (matches Python: no existence check)", async () => {
		const res = await app.request(
			`/api/attack/diagram-threats/${diagramThreatId}/techniques/T1190`,
			{ method: "DELETE", headers: { authorization: `Bearer ${ownerToken}` } },
		);
		expect(res.status).toBe(204);
	});
});
