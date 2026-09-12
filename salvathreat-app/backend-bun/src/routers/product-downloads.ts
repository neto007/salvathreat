/**
 * Port of `backend/app/routers/product_downloads.py`.
 *
 * Every endpoint here is read-only (`can_access_product`, never
 * `can_edit_product`) — verified by reading `_load_product`, the single
 * gate every handler goes through, rather than assumed. Mounted at
 * `/api/products` (same prefix as `products.ts`/`collaborators.ts`), so
 * paths below are relative to that.
 */
import { zipSync } from "fflate";
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { canAccessProduct, PermissionDenied } from "../auth/permissions";
import type { AuthUser } from "../auth/types";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import type { ProductForExport } from "../schemas/product-download";
import {
	parseBoolQueryParam,
	parseOptionalFloatQueryParam,
	productForExportInclude,
} from "../schemas/product-download";
import {
	diagramsPayload,
	htmlReport,
	isoOffset,
	markdownReport,
	safeFilename,
	securityStatusPayload,
	threatsCsv,
	threatsMitigationsRows,
} from "../services/product-export";
import { docxReport } from "../services/product-export-docx";
import { parseIntPathParam } from "../utils/fastapi-params";

export const productDownloadsRouter = new Hono<AppEnv>();
productDownloadsRouter.use("*", requireAuth);

/** Port of `_load_product`. */
async function loadProduct(
	productId: number,
	user: AuthUser,
): Promise<ProductForExport> {
	const product = await prisma.products.findUnique({
		where: { id: productId },
		...productForExportInclude,
	});
	if (!product) {
		throw new HttpError(404, "Product not found");
	}
	if (!canAccessProduct(user, product)) {
		throw new PermissionDenied("Not authorized to access this product");
	}
	return product;
}

function attachment(filename: string): Record<string, string> {
	return { "Content-Disposition": `attachment; filename="${filename}"` };
}

productDownloadsRouter.get("/:productId/download/diagrams", async (c) => {
	const productId = parseIntPathParam("product_id", c.req.param("productId"));
	const user = getCurrentUser(c);
	const product = await loadProduct(productId, user);

	const body = JSON.stringify(diagramsPayload(product), null, 2);
	return c.body(body, 200, {
		"content-type": "application/json",
		...attachment(`${safeFilename(product.name)}-diagrams.json`),
	});
});

productDownloadsRouter.get(
	"/:productId/download/threats-mitigations",
	async (c) => {
		const productId = parseIntPathParam("product_id", c.req.param("productId"));
		const user = getCurrentUser(c);
		const product = await loadProduct(productId, user);
		const [threats, mitigations] = threatsMitigationsRows(product);

		return c.body(threatsCsv(threats, mitigations), 200, {
			"content-type": "text/csv",
			...attachment(`${safeFilename(product.name)}-threats-mitigations.csv`),
		});
	},
);

productDownloadsRouter.get("/:productId/download/report", async (c) => {
	const productId = parseIntPathParam("product_id", c.req.param("productId"));
	const user = getCurrentUser(c);
	const product = await loadProduct(productId, user);
	const [threats, mitigations] = threatsMitigationsRows(product);

	return c.body(htmlReport(product, threats, mitigations), 200, {
		"content-type": "text/html",
		...attachment(`${safeFilename(product.name)}-report.html`),
	});
});

productDownloadsRouter.get("/:productId/download/bundle", async (c) => {
	const productId = parseIntPathParam("product_id", c.req.param("productId"));
	const user = getCurrentUser(c);
	const product = await loadProduct(productId, user);
	const [threats, mitigations] = threatsMitigationsRows(product);
	const slug = safeFilename(product.name);

	const docxBytes = await docxReport(product, threats, mitigations);
	const encoder = new TextEncoder();
	const readme =
		`SalvaThreat export for product: ${product.name}\n` +
		`Generated: ${isoOffset(new Date())}\n\n` +
		`- diagrams.json: full diagram data (ReactFlow nodes/edges) for re-import\n` +
		`- threats-mitigations.csv: all threats and mitigations across every diagram\n` +
		`- report.html: standalone HTML report — open in browser and Print → Save as PDF\n` +
		`- report.md: Markdown report — paste into GitHub PRs, wikis, or CI summaries\n` +
		`- report.docx: native Word report for audit deliverables\n`;

	const zipped = zipSync(
		{
			[`${slug}/diagrams.json`]: encoder.encode(
				JSON.stringify(diagramsPayload(product), null, 2),
			),
			[`${slug}/threats-mitigations.csv`]: encoder.encode(
				threatsCsv(threats, mitigations),
			),
			[`${slug}/report.html`]: encoder.encode(
				htmlReport(product, threats, mitigations),
			),
			[`${slug}/report.md`]: encoder.encode(
				markdownReport(product, threats, mitigations),
			),
			[`${slug}/report.docx`]: new Uint8Array(docxBytes),
			[`${slug}/README.txt`]: encoder.encode(readme),
		},
		{ level: 6 },
	);

	return c.body(new Uint8Array(zipped), 200, {
		"content-type": "application/zip",
		...attachment(`${slug}-salvathreat.zip`),
	});
});

productDownloadsRouter.get("/:productId/download/report.md", async (c) => {
	const productId = parseIntPathParam("product_id", c.req.param("productId"));
	const user = getCurrentUser(c);
	const product = await loadProduct(productId, user);
	const [threats, mitigations] = threatsMitigationsRows(product);

	return c.body(markdownReport(product, threats, mitigations), 200, {
		"content-type": "text/markdown",
		...attachment(`${safeFilename(product.name)}-report.md`),
	});
});

productDownloadsRouter.get("/:productId/download/report.docx", async (c) => {
	const productId = parseIntPathParam("product_id", c.req.param("productId"));
	const user = getCurrentUser(c);
	const product = await loadProduct(productId, user);
	const [threats, mitigations] = threatsMitigationsRows(product);

	const bytes = await docxReport(product, threats, mitigations);
	return c.body(new Uint8Array(bytes), 200, {
		"content-type":
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		...attachment(`${safeFilename(product.name)}-report.docx`),
	});
});

productDownloadsRouter.get("/:productId/security-status", async (c) => {
	const productId = parseIntPathParam("product_id", c.req.param("productId"));
	const failOnCritical = parseBoolQueryParam(
		"fail_on_critical",
		c.req.query("fail_on_critical"),
		false,
	);
	const failOnUnmitigatedHigh = parseBoolQueryParam(
		"fail_on_unmitigated_high",
		c.req.query("fail_on_unmitigated_high"),
		false,
	);
	const minMitigationRatio = parseOptionalFloatQueryParam(
		"min_mitigation_ratio",
		c.req.query("min_mitigation_ratio"),
	);
	const user = getCurrentUser(c);
	const product = await loadProduct(productId, user);
	const [threats, mitigations] = threatsMitigationsRows(product);

	const payload = securityStatusPayload(product, threats, mitigations, {
		failOnCritical,
		failOnUnmitigatedHigh,
		minMitigationRatio,
	});
	return c.json(payload);
});
