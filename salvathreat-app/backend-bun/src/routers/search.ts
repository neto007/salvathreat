/**
 * Port of `backend/app/routers/search.py`. Global search endpoint for
 * SalvaThreat: searches across products, diagrams, threats, and mitigations.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import type { AppEnv } from "../hono-env";
import type { GlobalSearchResponse } from "../schemas/search";
import { parseIntQueryParam } from "../utils/fastapi-params";

export const searchRouter = new Hono<AppEnv>();
searchRouter.use("*", requireAuth);

const PER_CATEGORY = 5;

const EMPTY_RESPONSE: GlobalSearchResponse = {
	products: [],
	diagrams: [],
	threats: [],
	mitigations: [],
};

searchRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	const q = c.req.query("q") ?? "";
	// `limit` is accepted and validated (FastAPI `Query(default=20)`, int) for
	// parity, but — same as the Python source — it is never actually used:
	// `per_category` below is a hardcoded 5 regardless of what the caller
	// passes. Preserved as-is; see docs/bun-migration-findings.md.
	parseIntQueryParam("limit", c.req.query("limit"), { default: 20 });

	if (q.trim().length < 2) {
		return c.json(EMPTY_RESPONSE);
	}

	const pattern = q.trim();

	// --- Accessible product IDs ---
	// NOTE: `role`, not `effectiveRole` — same quirk as
	// `products.ts::listProducts` (docs/bun-migration-findings.md #2): a user
	// who is only admin via a group role does not get the admin bypass here.
	// Ported as-is from `search.py`, which checks `current_user.role`.
	let accessibleProductIds: number[];
	if (user.role === "admin") {
		const rows = await prisma.products.findMany({ select: { id: true } });
		accessibleProductIds = rows.map((r) => r.id);
	} else {
		const rows = await prisma.products.findMany({
			where: {
				OR: [
					{ user_id: user.id },
					{ product_collaborators: { some: { user_id: user.id } } },
					{ is_public: true },
				],
			},
			select: { id: true },
		});
		accessibleProductIds = rows.map((r) => r.id);
	}

	// --- Products ---
	const productsRows = await prisma.products.findMany({
		where: {
			id: { in: accessibleProductIds },
			OR: [
				{ name: { contains: pattern, mode: "insensitive" } },
				{ description: { contains: pattern, mode: "insensitive" } },
			],
		},
		take: PER_CATEGORY,
	});
	const products = productsRows.map((p) => ({
		id: p.id,
		name: p.name,
		description: p.description,
		type: "product" as const,
	}));

	// --- Diagrams ---
	const diagramsRows = await prisma.diagrams.findMany({
		where: {
			product_id: { in: accessibleProductIds },
			name: { contains: pattern, mode: "insensitive" },
		},
		take: PER_CATEGORY,
	});
	// Collect product names for diagrams.
	const productMap = new Map<number, string>(
		productsRows.map((p) => [p.id, p.name]),
	);
	const extraProductIds = [
		...new Set(
			diagramsRows.map((d) => d.product_id).filter((id) => !productMap.has(id)),
		),
	];
	if (extraProductIds.length > 0) {
		const extraProducts = await prisma.products.findMany({
			where: { id: { in: extraProductIds } },
			select: { id: true, name: true },
		});
		for (const ep of extraProducts) productMap.set(ep.id, ep.name);
	}
	const diagrams = diagramsRows.map((d) => ({
		id: d.id,
		name: d.name,
		product_id: d.product_id,
		product_name: productMap.get(d.product_id) ?? "",
		type: "diagram" as const,
	}));

	// --- Threats (KB, non-custom only) ---
	const threatsRows = await prisma.threats.findMany({
		where: {
			is_custom: false,
			OR: [
				{ name: { contains: pattern, mode: "insensitive" } },
				{ category: { contains: pattern, mode: "insensitive" } },
				{ frameworks: { name: { contains: pattern, mode: "insensitive" } } },
			],
		},
		include: { frameworks: true },
		take: PER_CATEGORY,
	});
	const threats = threatsRows.map((t) => ({
		id: t.id,
		name: t.name,
		category: t.category,
		framework_name: t.frameworks.name,
		type: "threat" as const,
	}));

	// --- Mitigations (KB, non-custom only) ---
	const mitigationsRows = await prisma.mitigations.findMany({
		where: {
			is_custom: false,
			OR: [
				{ name: { contains: pattern, mode: "insensitive" } },
				{ category: { contains: pattern, mode: "insensitive" } },
			],
		},
		take: PER_CATEGORY,
	});
	const mitigations = mitigationsRows.map((m) => ({
		id: m.id,
		name: m.name,
		category: m.category,
		type: "mitigation" as const,
	}));

	return c.json({ products, diagrams, threats, mitigations });
});
