/**
 * Port of `_docx_report` in `backend/app/routers/product_downloads.py`
 * (uses `python-docx`) to the `docx` npm package.
 *
 * Not byte-for-byte XML equal — `python-docx` ships with a bundled
 * `default.docx` template carrying hundreds of built-in Word styles (that's
 * why the real `report.docx` has a 349KB `word/styles.xml`); `docx` (npm)
 * has no equivalent of Word's built-in "Light Grid Accent 1" table style,
 * so table borders are drawn explicitly here instead of referencing that
 * style by name. Structural/content equality is the bar (per the task
 * brief): same headings, same tables (same columns, same order, same
 * values), same paragraphs, verified section-by-section against a real
 * `report.docx` unzipped with `unzip -p ... word/document.xml`.
 *
 * One genuine finding from that comparison: the Python source calls
 * `doc.add_paragraph(text).italic = True` (product description, diagram
 * "Version: N" line) — `Paragraph` has no such attribute in `python-docx`,
 * so this silently creates an unused dynamic attribute and never actually
 * italicizes anything. Confirmed by inspecting the real `word/document.xml`:
 * no `<w:i/>` around either run. Ported as-is (no italic applied here
 * either) — see docs/bun-migration-findings.md.
 */
import {
	Document,
	HeadingLevel,
	Packer,
	Paragraph,
	Table,
	TableCell,
	TableRow,
	TextRun,
	WidthType,
} from "docx";
import type {
	MitigationExportRow,
	ProductForExport,
	ThreatExportRow,
} from "../schemas/product-download";
import { formatUtc } from "./product-export";

const GRAY = "6B7280";

const SEVERITY_COLORS: Record<string, string> = {
	critical: "B91C1C",
	high: "C2410C",
	medium: "B45309",
	low: "377F3B",
};

const CELL_BORDER = { style: "single", size: 4, color: "D1D5DB" } as const;
const CELL_BORDERS = {
	top: CELL_BORDER,
	bottom: CELL_BORDER,
	left: CELL_BORDER,
	right: CELL_BORDER,
};

function cell(
	text: string,
	opts?: { bold?: boolean; color?: string },
): TableCell {
	return new TableCell({
		borders: CELL_BORDERS,
		children: [
			new Paragraph({
				children: [new TextRun({ text, bold: opts?.bold, color: opts?.color })],
			}),
		],
	});
}

/** A cell whose text contains embedded `\n` — python-docx renders each `\n` as a `<w:br/>` within one run. */
function multilineCell(text: string): TableCell {
	const lines = text.split("\n");
	return new TableCell({
		borders: CELL_BORDERS,
		children: [
			new Paragraph({
				children: lines.map(
					(line, i) =>
						new TextRun({ text: line, break: i > 0 ? 1 : undefined }),
				),
			}),
		],
	});
}

function keyValueTable(rows: [string, string][]): Table {
	return new Table({
		width: { size: 100, type: WidthType.PERCENTAGE },
		rows: rows.map((r) => new TableRow({ children: [cell(r[0]), cell(r[1])] })),
	});
}

function headeredTable(headers: string[], rows: TableCell[][]): Table {
	return new Table({
		width: { size: 100, type: WidthType.PERCENTAGE },
		rows: [
			new TableRow({ children: headers.map((h) => cell(h, { bold: true })) }),
			...rows.map((r) => new TableRow({ children: r })),
		],
	});
}

const LEADING_NUMBER_RE = /^(\d+)/;
function leadingNumberSortKey(name: string): number {
	const match = LEADING_NUMBER_RE.exec(name);
	return match ? Number.parseInt(match[1]!, 10) : 9999;
}

function pyStr(v: string | number | null | undefined): string {
	if (v === null || v === undefined) return "None";
	return String(v);
}

interface DiagramNodeLike {
	id?: string;
	data?: { label?: string; type?: string };
}
interface DiagramEdgeLike {
	id?: string;
	source?: string;
	target?: string;
	label?: string | null;
	data?: { label?: string };
}
interface DiagramDataLike {
	nodes?: DiagramNodeLike[];
	edges?: DiagramEdgeLike[];
}

export async function docxReport(
	product: ProductForExport,
	threats: ThreatExportRow[],
	mitigations: MitigationExportRow[],
): Promise<Uint8Array> {
	const children: (Paragraph | Table)[] = [];

	children.push(
		new Paragraph({
			heading: HeadingLevel.TITLE,
			text: `Threat Model Report — ${product.name}`,
		}),
	);
	if (product.description) {
		// NOTE: no italic — see file-level comment (Python's `.italic = True` on a Paragraph is a no-op).
		children.push(new Paragraph({ text: product.description }));
	}

	const generated = formatUtc(new Date());
	children.push(
		new Paragraph({
			children: [
				new TextRun({ text: "Generated: ", bold: true }),
				new TextRun({ text: generated }),
			],
		}),
	);

	// Project metadata
	const metadataRows = (
		[
			["Status", product.status],
			["Business area", product.business_area],
			["Owner", product.owner_name],
			["Owner email", product.owner_email],
			["Repository", product.repository_url],
			["Application URL", product.application_url],
			["Confluence", product.confluence_url],
		] as [string, string | null][]
	).filter((row): row is [string, string] => !!row[1]);
	if (metadataRows.length) {
		children.push(
			new Paragraph({
				heading: HeadingLevel.HEADING_1,
				text: "Project Metadata",
			}),
		);
		children.push(keyValueTable(metadataRows));
	}

	// Summary counts (used both in the Summary section and unmitigated-high check elsewhere)
	const total = threats.length;
	const bySev = {
		critical: threats.filter((t) => t.severity === "critical").length,
		high: threats.filter((t) => t.severity === "high").length,
		medium: threats.filter((t) => t.severity === "medium").length,
		low: threats.filter((t) => t.severity === "low").length,
	};
	const mitigatedCount = threats.filter((t) => t.status === "mitigated").length;

	// Diagrams section
	children.push(
		new Paragraph({ heading: HeadingLevel.HEADING_1, text: "Diagrams" }),
	);
	if (product.diagrams.length) {
		for (const d of product.diagrams) {
			children.push(
				new Paragraph({ heading: HeadingLevel.HEADING_2, text: d.name }),
			);
			if (d.description) children.push(new Paragraph({ text: d.description }));
			// NOTE: no italic — see file-level comment.
			children.push(new Paragraph({ text: `Version: ${d.current_version}` }));

			const diagramData = (d.diagram_data ?? {}) as DiagramDataLike;
			const nodesList = diagramData.nodes ?? [];
			const edgesList = diagramData.edges ?? [];
			if (nodesList.length || edgesList.length) {
				children.push(
					new Paragraph({
						text: `Elements: ${nodesList.length} nodes, ${edgesList.length} data flows`,
					}),
				);

				if (nodesList.length) {
					const rows = nodesList.map((node) => [
						cell(String(node.data?.label ?? "")),
						cell(String(node.data?.type ?? "")),
					]);
					children.push(headeredTable(["Element", "Type"], rows));
				}

				if (edgesList.length) {
					children.push(new Paragraph({ text: "" }));
					const nodeLabels = new Map<string, string>();
					for (const n of nodesList)
						nodeLabels.set(n.id ?? "", n.data?.label ?? "");
					const sortedEdges = [...edgesList].sort(
						(a, b) =>
							leadingNumberSortKey(String(a.label || a.data?.label || "")) -
							leadingNumberSortKey(String(b.label || b.data?.label || "")),
					);
					const rows = sortedEdges.map((edge) => [
						cell(String(edge.label || edge.data?.label || "Data Flow")),
						cell(nodeLabels.get(edge.source ?? "") ?? edge.source ?? ""),
						cell(nodeLabels.get(edge.target ?? "") ?? edge.target ?? ""),
					]);
					children.push(headeredTable(["Data Flow", "From", "To"], rows));
				}
			}
			children.push(new Paragraph({ text: "" })); // spacing
		}
		children.push(
			new Paragraph({
				children: [
					new TextRun({
						text: "Note: Visual diagrams are available in the HTML report export.",
						size: 18,
						color: GRAY,
					}),
				],
			}),
		);
	} else {
		children.push(new Paragraph({ text: "No diagrams." }));
	}

	// Summary
	children.push(
		new Paragraph({ heading: HeadingLevel.HEADING_1, text: "Summary" }),
	);
	children.push(
		keyValueTable([
			["Total threats", String(total)],
			["Critical", String(bySev.critical)],
			["High", String(bySev.high)],
			["Medium", String(bySev.medium)],
			["Low", String(bySev.low)],
			[
				"Mitigated threats",
				`${mitigatedCount} (${total ? Math.round((mitigatedCount / total) * 100) : 0}%)`,
			],
			["Total mitigations", String(mitigations.length)],
		]),
	);

	// Threats & Mitigations
	children.push(
		new Paragraph({
			heading: HeadingLevel.HEADING_1,
			text: `Threats & Mitigations (${total})`,
		}),
	);
	if (threats.length) {
		const sorted = [...threats].sort(
			(a, b) =>
				leadingNumberSortKey(a.element_name) -
				leadingNumberSortKey(b.element_name),
		);
		const rows = sorted.map((t) => {
			const linkedMits = mitigations.filter(
				(m) => m.linked_threat_id === t.diagram_threat_id,
			);
			const mitsText = linkedMits.length
				? linkedMits
						.map((m) => `• ${m.mitigation_name} (${m.status})`)
						.join("\n")
				: "None";
			const sev = t.severity || "—";
			const sevColor =
				t.severity && SEVERITY_COLORS[t.severity]
					? SEVERITY_COLORS[t.severity]
					: undefined;
			return [
				cell(pyStr(t.diagram)),
				cell(pyStr(t.element_name)),
				cell(pyStr(t.threat_name)),
				cell(pyStr(t.category)),
				cell(sev, sevColor ? { bold: true, color: sevColor } : undefined),
				cell(pyStr(t.status)),
				multilineCell(mitsText),
			];
		});
		children.push(
			headeredTable(
				[
					"Diagram",
					"Data Flow / Element",
					"Threat",
					"Category",
					"Severity",
					"Status",
					"Mitigations",
				],
				rows,
			),
		);
	} else {
		children.push(new Paragraph({ text: "No threats recorded." }));
	}

	children.push(
		new Paragraph({
			children: [
				new TextRun({
					text: `Generated by ThreatAtlas on ${generated}.`,
					size: 16,
					color: GRAY,
				}),
			],
		}),
	);

	const doc = new Document({ sections: [{ children }] });
	return Packer.toBuffer(doc);
}
