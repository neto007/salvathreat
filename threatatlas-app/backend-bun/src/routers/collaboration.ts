/**
 * Port of `backend/app/routers/collaboration.py` — real-time diagram
 * presence over WebSocket, using Hono's Bun adapter (`upgradeWebSocket`).
 *
 * Message contract (server -> client and client -> server) is identical to
 * the Python source — see that file's module docstring, reproduced here.
 */
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { upgradeWebSocket } from "hono/bun";
import type { WSContext } from "hono/ws";
import { decodeAccessToken, InvalidToken } from "../auth/jwt";
import { canAccessProduct, canEditProduct } from "../auth/permissions";
import type { AuthUser } from "../auth/types";
import { computeEffectiveRole } from "../auth/types";
import { prisma } from "../database";
import type { AppEnv } from "../hono-env";

export const collaborationRouter = new Hono<AppEnv>();

// ── colour palette ────────────────────────────────────────────────────────────

const PALETTE = [
	"#6366f1",
	"#ec4899",
	"#f59e0b",
	"#10b981",
	"#3b82f6",
	"#8b5cf6",
	"#ef4444",
	"#14b8a6",
];

function colorFor(userId: number): string {
	return PALETTE[userId % PALETTE.length]!;
}

// ── connection manager ────────────────────────────────────────────────────────

interface RoomEntry {
	/**
	 * Hono's Bun adapter calls `createWSContext(ws)` fresh on every single
	 * event (open/message/close — see `node_modules/hono/dist/adapter/bun/websocket.js`),
	 * so the `WSContext` object itself has a NEW identity each time. Found
	 * live: comparing `entry.ws === ws` across `onOpen` vs `onClose` never
	 * matched, so disconnect/exclude-self-from-broadcast silently did
	 * nothing — the "disconnect broadcasts user_left" test hung waiting for
	 * a message that was never sent. `WSContext.raw` is the one thing that
	 * stays the same underlying object across all three events; key on that.
	 */
	raw: unknown;
	ws: WSContext;
	userId: number;
	userName: string;
	color: string;
}

class ConnectionManager {
	private rooms = new Map<number, RoomEntry[]>();

	connect(diagramId: number, entry: RoomEntry): void {
		const room = this.rooms.get(diagramId) ?? [];
		room.push(entry);
		this.rooms.set(diagramId, room);
	}

	/** Remove ws from room. Returns the removed entry, or undefined. */
	disconnect(diagramId: number, ws: WSContext): RoomEntry | undefined {
		const room = this.rooms.get(diagramId);
		if (!room) return undefined;
		const index = room.findIndex((e) => e.raw === ws.raw);
		if (index === -1) return undefined;
		const [entry] = room.splice(index, 1);
		if (room.length === 0) this.rooms.delete(diagramId);
		return entry;
	}

	getUsers(
		diagramId: number,
	): { user_id: number; user_name: string; color: string }[] {
		return (this.rooms.get(diagramId) ?? []).map((e) => ({
			user_id: e.userId,
			user_name: e.userName,
			color: e.color,
		}));
	}

	broadcast(diagramId: number, message: unknown, excludeWs?: WSContext): void {
		for (const entry of this.rooms.get(diagramId) ?? []) {
			if (excludeWs && entry.raw === excludeWs.raw) continue;
			try {
				entry.ws.send(JSON.stringify(message));
			} catch {
				// best-effort — a dead socket is cleaned up by its own close handler
			}
		}
	}
}

const manager = new ConnectionManager();

const MUTATING_MESSAGE_TYPES = new Set([
	"diagram_saved",
	"diagram_sync",
	"node_op",
]);

// ── auth helper ───────────────────────────────────────────────────────────────

function hashToken(raw: string): string {
	return createHash("sha256").update(raw, "utf-8").digest("hex");
}

/** Return a User if the token is a valid JWT or API token, else null. Mirrors `_authenticate`. */
async function authenticate(token: string) {
	try {
		const payload = await decodeAccessToken(token);
		const sub = payload.sub;
		if (sub !== undefined && sub !== null) {
			const userId = Number(sub);
			if (Number.isInteger(userId)) {
				const user = await prisma.users.findUnique({ where: { id: userId } });
				if (user?.is_active) return user;
			}
		}
	} catch (err) {
		if (!(err instanceof InvalidToken)) throw err;
	}

	if (token.startsWith("ta_")) {
		const tokenRow = await prisma.api_tokens.findUnique({
			where: { token_hash: hashToken(token) },
		});
		if (!tokenRow) return null;
		if (tokenRow.expires_at && tokenRow.expires_at < new Date()) return null;
		const user = await prisma.users.findUnique({
			where: { id: tokenRow.user_id },
		});
		if (user?.is_active) {
			await prisma.api_tokens
				.update({
					where: { id: tokenRow.id },
					data: { last_used_at: new Date() },
				})
				.catch(() => {});
			return user;
		}
	}

	return null;
}

async function toAuthUserFresh(userId: number): Promise<AuthUser | null> {
	const row = await prisma.users.findUnique({
		where: { id: userId, is_active: true },
		include: { user_groups: { include: { groups: true } } },
	});
	if (!row) return null;
	const groupRoles = row.user_groups.map((ug) => ug.groups.role);
	return {
		id: row.id,
		email: row.email,
		username: row.username,
		fullName: row.full_name,
		isActive: row.is_active,
		role: row.role,
		effectiveRole: computeEffectiveRole(row.role, groupRoles),
		ldapProvider: row.ldap_provider,
		createdAt: row.created_at,
		locale: row.locale,
	};
}

/**
 * Re-evaluate edit access for every collaborative mutation. Permissions can
 * change while a socket remains open — a fresh lookup prevents a demoted
 * user from continuing to alter other clients' live canvas state.
 */
async function canEditDiagram(
	userId: number,
	diagramId: number,
): Promise<boolean> {
	const user = await toAuthUserFresh(userId);
	if (!user) return false;
	const diagram = await prisma.diagrams.findUnique({
		where: { id: diagramId },
		include: { products: { include: { product_collaborators: true } } },
	});
	if (!diagram) return false;
	return canEditProduct(user, diagram.products);
}

// ── WebSocket endpoint ────────────────────────────────────────────────────────

collaborationRouter.get(
	"/ws/diagrams/:diagramId",
	upgradeWebSocket((c) => {
		const diagramId = Number(c.req.param("diagramId"));
		const token = c.req.query("token") ?? "";
		let userId = 0;
		let userName = "";
		let color = "";
		let authorized = false;

		return {
			onOpen: async (_event, ws) => {
				const user = await authenticate(token);
				if (!user) {
					ws.send(JSON.stringify({ type: "error", message: "unauthorized" }));
					ws.close(4401);
					return;
				}

				const authUser = await toAuthUserFresh(user.id);
				const diagram = authUser
					? await prisma.diagrams.findUnique({
							where: { id: diagramId },
							include: {
								products: { include: { product_collaborators: true } },
							},
						})
					: null;
				if (
					!authUser ||
					!diagram ||
					!canAccessProduct(authUser, diagram.products)
				) {
					ws.send(JSON.stringify({ type: "error", message: "forbidden" }));
					ws.close(4403);
					return;
				}

				userId = user.id;
				userName = user.username || user.email;
				color = colorFor(userId);
				authorized = true;

				manager.connect(diagramId, {
					raw: ws.raw,
					ws,
					userId,
					userName,
					color,
				});

				// 1. Tell the new client who is already in the room (including themselves).
				ws.send(
					JSON.stringify({
						type: "room_state",
						users: manager.getUsers(diagramId),
					}),
				);

				// 2. Tell everyone else that this user joined.
				manager.broadcast(
					diagramId,
					{
						type: "user_joined",
						user: { user_id: userId, user_name: userName, color },
					},
					ws,
				);
			},

			onMessage: async (event, ws) => {
				if (!authorized) return;

				let data: Record<string, unknown>;
				try {
					data = JSON.parse(typeof event.data === "string" ? event.data : "");
				} catch {
					return; // Non-JSON frame — skip silently, same as the Python `except Exception: continue`.
				}
				const msgType = data.type;

				if (
					typeof msgType === "string" &&
					MUTATING_MESSAGE_TYPES.has(msgType) &&
					!(await canEditDiagram(userId, diagramId))
				) {
					ws.send(JSON.stringify({ type: "error", message: "read_only" }));
					return;
				}

				if (msgType === "diagram_saved") {
					manager.broadcast(
						diagramId,
						{ type: "diagram_updated", user_name: userName, user_id: userId },
						ws,
					);
				} else if (msgType === "cursor_move") {
					manager.broadcast(
						diagramId,
						{
							type: "cursor_update",
							user_id: userId,
							user_name: userName,
							color,
							x: data.x ?? 0,
							y: data.y ?? 0,
						},
						ws,
					);
				} else if (msgType === "diagram_sync") {
					manager.broadcast(
						diagramId,
						{
							type: "diagram_sync",
							user_id: userId,
							user_name: userName,
							nodes: data.nodes ?? [],
							edges: data.edges ?? [],
						},
						ws,
					);
				} else if (msgType === "node_op") {
					const op = data.op;
					if (
						op === "add" ||
						op === "move" ||
						op === "update" ||
						op === "delete"
					) {
						manager.broadcast(
							diagramId,
							{
								type: "node_op",
								user_id: userId,
								user_name: userName,
								op,
								element_type: data.element_type ?? "node",
								element: data.element,
							},
							ws,
						);
					}
				}
				// All other message types are silently ignored.
			},

			onClose: (_event, ws) => {
				if (!authorized) return;
				const entry = manager.disconnect(diagramId, ws);
				if (entry) {
					manager.broadcast(diagramId, {
						type: "user_left",
						user: { user_id: userId, user_name: userName, color },
					});
				}
			},
		};
	}),
);
