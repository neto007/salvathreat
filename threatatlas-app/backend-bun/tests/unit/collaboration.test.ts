/**
 * Real WebSocket integration test for `backend/app/routers/collaboration.py`
 * (ported to `src/routers/collaboration.ts`). Starts a real `Bun.serve()`
 * instance (WebSocket upgrade needs an actual listening socket — the
 * in-process `app.fetch()` pattern used by the HTTP contract tests doesn't
 * cover this) and connects real `WebSocket` clients against it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { serve } from "bun";
import { websocket } from "hono/bun";
import { createAccessToken } from "../../src/auth/jwt";
import { prisma } from "../../src/database";
import { app } from "../../src/main";

const PORT = 18811;
let server: ReturnType<typeof serve>;

const ADMIN_EMAIL = "admin@acme.com";
const ADMIN_PASSWORD = "Admin@1234";

let ownerToken: string;
let ownerId: number;
let strangerToken: string;
let strangerId: number;
let viewerToken: string;
let viewerId: number;
let productId: number;
let diagramId: number;

async function login(email: string, password: string) {
	const res = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, password }),
	});
	const body = (await res.json()) as { access_token: string };
	return body.access_token;
}

/** Wait for the next JSON message on a socket, or reject after `ms`. */
function nextMessage(
	ws: WebSocket,
	ms = 2000,
): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error("timeout waiting for message")),
			ms,
		);
		ws.addEventListener(
			"message",
			(event) => {
				clearTimeout(timer);
				resolve(JSON.parse(event.data as string));
			},
			{ once: true },
		);
	});
}

function waitOpen(ws: WebSocket): Promise<void> {
	return new Promise((resolve, reject) => {
		ws.addEventListener("open", () => resolve(), { once: true });
		ws.addEventListener("error", () => reject(new Error("ws error")), {
			once: true,
		});
	});
}

function waitClose(ws: WebSocket): Promise<{ code: number }> {
	return new Promise((resolve) => {
		ws.addEventListener("close", (e) => resolve({ code: e.code }), {
			once: true,
		});
	});
}

beforeAll(async () => {
	server = serve({ port: PORT, fetch: app.fetch, websocket });

	ownerToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
	const me = await (
		await app.request("/api/auth/me", {
			headers: { authorization: `Bearer ${ownerToken}` },
		})
	).json();
	ownerId = (me as { id: number }).id;

	const stranger = await prisma.users.create({
		data: {
			email: "bun-test-collab-ws-stranger@t.example",
			username: "bun-test-collab-ws-stranger",
			is_active: true,
			is_superuser: false,
			role: "standard",
		},
	});
	strangerId = stranger.id;
	strangerToken = await createAccessToken({ sub: String(stranger.id) });

	const viewer = await prisma.users.create({
		data: {
			email: "bun-test-collab-ws-viewer@t.example",
			username: "bun-test-collab-ws-viewer",
			is_active: true,
			is_superuser: false,
			role: "read_only",
		},
	});
	viewerId = viewer.id;
	viewerToken = await createAccessToken({ sub: String(viewer.id) });

	const productRes = await app.request("/api/products", {
		method: "POST",
		headers: {
			authorization: `Bearer ${ownerToken}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ name: "bun-test-collab-ws-product" }),
	});
	({ id: productId } = (await productRes.json()) as { id: number });

	const diagramRes = await app.request("/api/diagrams", {
		method: "POST",
		headers: {
			authorization: `Bearer ${ownerToken}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({
			name: "bun-test-collab-ws-diagram",
			product_id: productId,
		}),
	});
	({ id: diagramId } = (await diagramRes.json()) as { id: number });
});

afterAll(async () => {
	server.stop(true);
	await prisma.diagrams
		.deleteMany({ where: { product_id: productId } })
		.catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
	await prisma.users
		.deleteMany({ where: { id: { in: [strangerId, viewerId] } } })
		.catch(() => {});
});

describe("WebSocket auth", () => {
	test("missing/invalid token -> error + close 4401", async () => {
		const ws = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=bogus`,
		);
		await waitOpen(ws);
		const msg = await nextMessage(ws);
		expect(msg).toEqual({ type: "error", message: "unauthorized" });
		const closed = await waitClose(ws);
		expect(closed.code).toBe(4401);
	});

	test("valid token but no product access -> error + close 4403", async () => {
		const ws = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${strangerToken}`,
		);
		await waitOpen(ws);
		const msg = await nextMessage(ws);
		expect(msg).toEqual({ type: "error", message: "forbidden" });
		const closed = await waitClose(ws);
		expect(closed.code).toBe(4403);
	});
});

describe("presence and relay", () => {
	test("join sends room_state, then broadcasts user_joined to existing members", async () => {
		const wsA = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${ownerToken}`,
		);
		await waitOpen(wsA);
		const roomState = await nextMessage(wsA);
		expect(roomState).toEqual({
			type: "room_state",
			users: [
				{
					user_id: ownerId,
					user_name: "admin",
					color: expect.any(String) as unknown as string,
				},
			],
		});

		const joinedPromise = nextMessage(wsA);
		// grant the viewer read-only access so they can join without a 403
		await prisma.product_collaborators.create({
			data: {
				product_id: productId,
				user_id: viewerId,
				role: "viewer",
				added_by: ownerId,
			},
		});

		const wsB = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${viewerToken}`,
		);
		await waitOpen(wsB);
		await nextMessage(wsB); // wsB's own room_state

		const joined = await joinedPromise;
		expect(joined).toMatchObject({
			type: "user_joined",
			user: { user_id: viewerId, user_name: "bun-test-collab-ws-viewer" },
		});

		wsA.close();
		wsB.close();
		await Promise.all([waitClose(wsA), waitClose(wsB)]);
	});

	test("diagram_saved relays diagram_updated to the other client only", async () => {
		const wsA = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${ownerToken}`,
		);
		await waitOpen(wsA);
		await nextMessage(wsA); // room_state

		const wsB = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${viewerToken}`,
		);
		await waitOpen(wsB);
		await nextMessage(wsB); // room_state
		await nextMessage(wsA); // user_joined for B, seen by A

		const updatePromise = nextMessage(wsB);
		wsA.send(JSON.stringify({ type: "diagram_saved" }));
		const update = await updatePromise;
		expect(update).toEqual({
			type: "diagram_updated",
			user_name: "admin",
			user_id: ownerId,
		});

		wsA.close();
		wsB.close();
		await Promise.all([waitClose(wsA), waitClose(wsB)]);
	});

	test("cursor_move relays cursor_update with position", async () => {
		const wsA = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${ownerToken}`,
		);
		await waitOpen(wsA);
		await nextMessage(wsA);
		const wsB = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${viewerToken}`,
		);
		await waitOpen(wsB);
		await nextMessage(wsB);
		await nextMessage(wsA);

		const cursorPromise = nextMessage(wsB);
		wsA.send(JSON.stringify({ type: "cursor_move", x: 42, y: 7 }));
		const cursor = await cursorPromise;
		expect(cursor).toMatchObject({
			type: "cursor_update",
			user_id: ownerId,
			x: 42,
			y: 7,
		});

		wsA.close();
		wsB.close();
		await Promise.all([waitClose(wsA), waitClose(wsB)]);
	});

	test("a read-only viewer's diagram_saved is rejected with read_only, not relayed", async () => {
		const wsA = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${ownerToken}`,
		);
		await waitOpen(wsA);
		await nextMessage(wsA);
		const wsB = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${viewerToken}`,
		);
		await waitOpen(wsB);
		await nextMessage(wsB);
		await nextMessage(wsA);

		const errorPromise = nextMessage(wsB);
		wsB.send(JSON.stringify({ type: "diagram_saved" }));
		const err = await errorPromise;
		expect(err).toEqual({ type: "error", message: "read_only" });

		wsA.close();
		wsB.close();
		await Promise.all([waitClose(wsA), waitClose(wsB)]);
	});

	test("disconnect broadcasts user_left to the remaining client", async () => {
		const wsA = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${ownerToken}`,
		);
		await waitOpen(wsA);
		await nextMessage(wsA);
		const wsB = new WebSocket(
			`ws://localhost:${PORT}/ws/diagrams/${diagramId}?token=${viewerToken}`,
		);
		await waitOpen(wsB);
		await nextMessage(wsB);
		await nextMessage(wsA); // user_joined

		const leftPromise = nextMessage(wsA);
		wsB.close();
		const left = await leftPromise;
		expect(left).toMatchObject({
			type: "user_left",
			user: { user_id: viewerId },
		});

		wsA.close();
		await waitClose(wsA);
	});
});
