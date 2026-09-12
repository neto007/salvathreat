/**
 * Port of the helper functions in `backend/app/routers/product_downloads.py`
 * (everything except the DOCX builder, which lives in
 * `product-export-docx.ts` since it needs the `docx` npm package, and the
 * ZIP bundle, which is assembled directly in the router with `fflate`).
 *
 * Function names and behavior mirror the Python source 1:1, including its
 * per-format inconsistencies around `null` category/description handling
 * (CSV renders `null` as an empty cell via the stdlib `csv` module's
 * behavior; the HTML report's local `esc()` renders `null`/`""` as an
 * em-dash; the Markdown report and DOCX report interpolate/`str()` a
 * `null` as the literal text `"None"`) — verified against a real
 * `python-docx`/`csv` fixture, not guessed. See docs/bun-migration-plan.md
 * §4 rule 6: these are quirks of the source, ported as-is rather than
 * unified.
 */

import type {
	DiagramForExport,
	MitigationExportRow,
	ProductForExport,
	ThreatExportRow,
} from "../schemas/product-download";
import { renderDiagramSvg } from "../utils/diagram-svg";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Port of `_safe_filename`. Python's `str.isalnum()` is Unicode-aware (letters + digits of any script), reproduced with `\p{L}`/`\p{N}`. */
export function safeFilename(name: string): string {
	let out = "";
	for (const ch of name) {
		out += /[\p{L}\p{N}_-]/u.test(ch) ? ch : "_";
	}
	out = out.replace(/^_+|_+$/g, "");
	return out || "product";
}

/** Python's `datetime.isoformat()` on a UTC-aware datetime: `+00:00`, not `Z` — see analytics.ts's `isoOffset` for the same documented quirk. */
export function isoOffset(d: Date): string {
	return d.toISOString().replace("Z", "+00:00");
}

/** Mimics Python's `str(x)` for values that get explicitly `str()`-cast in the DOCX/Markdown builders, where `None` renders as the literal text `None`. */
function pyStr(v: string | number | null | undefined): string {
	if (v === null || v === undefined) return "None";
	return String(v);
}

const LEADING_NUMBER_RE = /^(\d+)/;

function leadingNumberSortKey(name: string): number {
	const match = LEADING_NUMBER_RE.exec(name);
	return match ? Number.parseInt(match[1]!, 10) : 9999;
}

interface DiagramNodeLike {
	id?: string;
	data?: { label?: string };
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

// ---------------------------------------------------------------------------
// diagrams.json
// ---------------------------------------------------------------------------

export function diagramsPayload(product: ProductForExport) {
	return {
		product: {
			id: product.id,
			name: product.name,
			description: product.description,
			status: product.status,
			business_area: product.business_area,
			owner_name: product.owner_name,
			owner_email: product.owner_email,
			repository_url: product.repository_url,
			application_url: product.application_url,
			confluence_url: product.confluence_url,
		},
		exported_at: isoOffset(new Date()),
		diagrams: product.diagrams.map((d) => ({
			id: d.id,
			name: d.name,
			description: d.description,
			current_version: d.current_version,
			created_at: d.created_at ? isoOffset(d.created_at) : null,
			data: d.diagram_data ?? {},
		})),
	};
}

// ---------------------------------------------------------------------------
// threats/mitigations rows — shared by CSV, HTML, Markdown, DOCX, security-status
// ---------------------------------------------------------------------------

export function threatsMitigationsRows(
	product: ProductForExport,
): [ThreatExportRow[], MitigationExportRow[]] {
	const threats: ThreatExportRow[] = [];
	const mitigations: MitigationExportRow[] = [];

	for (const d of product.diagrams) {
		const elementLabels = new Map<string, string>();
		const diagramData = (d.diagram_data ?? {}) as DiagramDataLike;
		for (const node of diagramData.nodes ?? []) {
			const nid = node?.id ?? "";
			const label = node?.data?.label ?? "";
			if (nid && label) elementLabels.set(nid, label);
		}
		for (const edge of diagramData.edges ?? []) {
			const eid = edge?.id ?? "";
			const label = edge?.label || edge?.data?.label || "";
			if (eid && label) elementLabels.set(eid, label);
		}

		for (const dt of d.diagram_threats) {
			const elementName =
				elementLabels.get(dt.element_id) ?? dt.element_id ?? "";
			threats.push({
				diagram: d.name,
				diagram_threat_id: dt.id,
				element_id: dt.element_id,
				element_name: elementName,
				element_type: dt.element_type,
				threat_name: dt.threats.name,
				category: dt.threats.category,
				description: dt.threats.description,
				status: dt.status,
				severity: dt.severity,
				likelihood: dt.likelihood,
				impact: dt.impact,
				risk_score: dt.risk_score,
				comments: dt.comments ?? "",
			});
		}

		for (const dm of d.diagram_mitigations) {
			const elementName =
				elementLabels.get(dm.element_id) ?? dm.element_id ?? "";
			mitigations.push({
				diagram: d.name,
				element_id: dm.element_id,
				element_name: elementName,
				element_type: dm.element_type,
				mitigation_name: dm.mitigations.name,
				category: dm.mitigations.category,
				description: dm.mitigations.description,
				status: dm.status,
				linked_threat_id: dm.threat_id,
				comments: dm.comments ?? "",
			});
		}
	}

	return [threats, mitigations];
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function csvField(raw: string | number | null | undefined): string {
	const value = raw === null || raw === undefined ? "" : String(raw);
	if (/[",\r\n]/.test(value)) {
		return `"${value.replace(/"/g, '""')}"`;
	}
	return value;
}

/** Python's `csv` module default dialect: comma-delimited, CRLF row terminator. */
function csvRow(fields: (string | number | null | undefined)[]): string {
	return `${fields.map(csvField).join(",")}\r\n`;
}

export function threatsCsv(
	threats: ThreatExportRow[],
	mitigations: MitigationExportRow[],
): string {
	let out = "# Threats\n";
	out += csvRow([
		"Diagram",
		"Data Flow / Element",
		"Threat",
		"Category",
		"Status",
		"Severity",
		"Risk Score",
		"Description",
		"Mitigations",
	]);

	const sortedThreats = [...threats].sort(
		(a, b) =>
			leadingNumberSortKey(a.element_name) -
			leadingNumberSortKey(b.element_name),
	);
	for (const t of sortedThreats) {
		const linkedMits = mitigations.filter(
			(m) => m.linked_threat_id === t.diagram_threat_id,
		);
		const mitsText = linkedMits.length
			? linkedMits.map((m) => `${m.mitigation_name} (${m.status})`).join("; ")
			: "None";
		out += csvRow([
			t.diagram,
			t.element_name,
			t.threat_name,
			t.category,
			t.status,
			t.severity,
			t.risk_score,
			t.description,
			mitsText,
		]);
	}
	if (threats.length === 0) out += "(no threats)\n";

	out += "\n# Mitigations\n";
	out += csvRow([
		"Diagram",
		"Data Flow / Element",
		"Mitigation",
		"Category",
		"Status",
		"Description",
	]);
	for (const m of mitigations) {
		out += csvRow([
			m.diagram,
			m.element_name,
			m.mitigation_name,
			m.category,
			m.status,
			m.description,
		]);
	}
	if (mitigations.length === 0) out += "(no mitigations)\n";

	return out;
}

// ---------------------------------------------------------------------------
// HTML report
// ---------------------------------------------------------------------------

/** Local `esc()` from `_html_report`: renders `None`/`""` as an em-dash instead of an empty string. */
function htmlEsc(v: string | number | null | undefined): string {
	if (v === null || v === undefined || v === "") return "—";
	return escapeHtml(String(v));
}

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#x27;");
}

function diagramSnapshotOrSvg(d: DiagramForExport): string {
	if (d.snapshot) {
		return `<div style="margin:12px 0;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;"><img src="${d.snapshot}" style="width:100%;display:block;" alt="${escapeHtml(d.name)}"/></div>`;
	}
	const svg = renderDiagramSvg(d.diagram_data as DiagramDataLike | null);
	if (svg) {
		return `<div style="margin:12px 0;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;overflow-x:auto;">${svg}</div>`;
	}
	return "";
}

export function htmlReport(
	product: ProductForExport,
	threats: ThreatExportRow[],
	mitigations: MitigationExportRow[],
): string {
	const metadataRows: [string, string | null][] = [
		["Status", product.status],
		["Business area", product.business_area],
		[
			"Owner",
			`${product.owner_name ?? ""} ${product.owner_email ? `<${product.owner_email}>` : ""}`.trim(),
		],
		["Repository", product.repository_url],
		["Application URL", product.application_url],
		["Confluence", product.confluence_url],
	];
	const metaHtml = metadataRows
		.filter(([, v]) => !!v)
		.map(([k, v]) => `<tr><th>${htmlEsc(k)}</th><td>${htmlEsc(v)}</td></tr>`)
		.join("");

	function threatRow(t: ThreatExportRow): string {
		const linkedMits = mitigations.filter(
			(m) => m.linked_threat_id === t.diagram_threat_id,
		);
		const mitsHtml = linkedMits.length
			? linkedMits
					.map(
						(m) =>
							`<span style="color:#059669;font-size:12px;">✓ ${htmlEsc(m.mitigation_name)} (${htmlEsc(m.status)})</span>`,
					)
					.join("<br/>")
			: '<span style="color:#9ca3af;font-size:12px;">No mitigations</span>';

		return (
			"<tr>" +
			`<td>${htmlEsc(t.diagram)}</td>` +
			`<td>${htmlEsc(t.element_name)}</td>` +
			`<td><strong>${htmlEsc(t.threat_name)}</strong><br/><span style='font-size:12px;color:#666;'>${htmlEsc((t.description ?? "").slice(0, 100))}</span></td>` +
			`<td>${htmlEsc(t.category)}</td>` +
			`<td>${htmlEsc(t.status)}</td>` +
			`<td>${htmlEsc(t.severity)}</td>` +
			`<td>${htmlEsc(t.risk_score)}</td>` +
			`<td>${mitsHtml}</td>` +
			"</tr>"
		);
	}

	const sortedThreats = [...threats].sort(
		(a, b) =>
			leadingNumberSortKey(a.element_name) -
			leadingNumberSortKey(b.element_name),
	);
	const threatsHtml = sortedThreats.length
		? sortedThreats.map(threatRow).join("")
		: '<tr><td colspan="8">No threats recorded.</td></tr>';

	let diagramsHtml = "";
	for (const d of product.diagrams) {
		diagramsHtml += `<li><strong>${htmlEsc(d.name)}</strong> — ${d.description ? htmlEsc(d.description) : "no description"} <em>(v${d.current_version})</em></li>`;
		diagramsHtml += diagramSnapshotOrSvg(d);
	}
	if (!diagramsHtml) diagramsHtml = "<li>No diagrams.</li>";

	const generated = formatUtc(new Date());

	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Threat Model Report — ${htmlEsc(product.name)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          margin: 40px auto; max-width: 1100px; color: #222; }
  h1 { border-bottom: 3px solid #3b82f6; padding-bottom: 10px; }
  h2 { margin-top: 40px; border-bottom: 1px solid #e5e7eb; padding-bottom: 6px; }
  table { border-collapse: collapse; width: 100%; margin-top: 12px; font-size: 13px; }
  th, td { border: 1px solid #d1d5db; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #f3f4f6; font-weight: 600; }
  .meta th { width: 160px; background: #f9fafb; }
  .footer { margin-top: 60px; color: #6b7280; font-size: 11px; text-align: center; }
  @media print { body { margin: 20px; } h1 { page-break-after: avoid; } table { page-break-inside: avoid; } }
</style>
</head>
<body>
<h1>Threat Model Report — ${htmlEsc(product.name)}</h1>
<p><em>${htmlEsc(product.description ?? "")}</em></p>

<h2>Project Metadata</h2>
<table class="meta">${metaHtml || "<tr><td>No project metadata provided.</td></tr>"}</table>

<h2>Diagrams</h2>
<ul>${diagramsHtml}</ul>

<h2>Threats &amp; Mitigations (${threats.length})</h2>
<table>
  <thead><tr>
    <th>Diagram</th><th>Data Flow / Element</th><th>Threat</th><th>Category</th>
    <th>Status</th><th>Severity</th><th>Risk</th><th>Mitigations</th>
  </tr></thead>
  <tbody>${threatsHtml}</tbody>
</table>

<p class="footer">Generated by SalvaThreat on ${generated}. Use your browser's Print → Save as PDF to export.</p>
</body>
</html>
`;
}

/** Port of `datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")`. */
export function formatUtc(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

// ---------------------------------------------------------------------------
// Markdown report
// ---------------------------------------------------------------------------

export function markdownReport(
	product: ProductForExport,
	threats: ThreatExportRow[],
	mitigations: MitigationExportRow[],
): string {
	const now = formatUtc(new Date());
	const lines: string[] = [
		`# Threat Model Report — ${product.name}`,
		"",
		`**Generated:** ${now}  `,
	];
	if (product.status) lines.push(`**Status:** ${product.status}  `);
	if (product.business_area)
		lines.push(`**Business Area:** ${product.business_area}  `);
	if (product.owner_name)
		lines.push(
			`**Owner:** ${product.owner_name}${product.owner_email ? ` <${product.owner_email}>` : ""}  `,
		);
	if (product.repository_url)
		lines.push(`**Repository:** ${product.repository_url}  `);
	if (product.confluence_url)
		lines.push(`**Confluence:** ${product.confluence_url}  `);
	lines.push("");

	const totalT = threats.length;
	const critical = threats.filter((t) => t.severity === "critical").length;
	const high = threats.filter((t) => t.severity === "high").length;
	const medium = threats.filter((t) => t.severity === "medium").length;
	const low = threats.filter((t) => t.severity === "low").length;
	const mitigatedCount = threats.filter((t) => t.status === "mitigated").length;
	const activeMits = mitigations.filter(
		(m) => m.status === "implemented" || m.status === "verified",
	).length;
	const ratio = totalT ? Math.round((mitigatedCount / totalT) * 100) : 0;

	lines.push(
		"## Summary",
		"",
		"| Metric | Value |",
		"|--------|-------|",
		`| Total threats | ${totalT} |`,
		`| Critical | ${critical} |`,
		`| High | ${high} |`,
		`| Medium | ${medium} |`,
		`| Low | ${low} |`,
		`| Mitigated threats | ${mitigatedCount} (${ratio}%) |`,
		`| Active mitigations | ${activeMits} / ${mitigations.length} |`,
		"",
	);

	const diagramsSeen = new Map<string, ThreatExportRow[]>();
	for (const t of threats) {
		const list = diagramsSeen.get(t.diagram) ?? [];
		list.push(t);
		diagramsSeen.set(t.diagram, list);
	}

	lines.push("## Threats", "");
	for (const [diagName, diagThreats] of diagramsSeen) {
		lines.push(
			`### ${diagName}`,
			"",
			"| Element | Threat | Category | Severity | Status | Risk Score |",
			"|---------|--------|----------|----------|--------|------------|",
		);
		for (const t of diagThreats) {
			const sev = t.severity || "—";
			const rs =
				t.risk_score !== null && t.risk_score !== undefined
					? String(t.risk_score)
					: "—";
			lines.push(
				`| ${t.element_id} | ${t.threat_name} | ${pyStr(t.category)} | ${sev} | ${t.status} | ${rs} |`,
			);
		}
		lines.push("");
	}

	lines.push("## Mitigations", "");
	if (mitigations.length) {
		const mitByDiag = new Map<string, MitigationExportRow[]>();
		for (const m of mitigations) {
			const list = mitByDiag.get(m.diagram) ?? [];
			list.push(m);
			mitByDiag.set(m.diagram, list);
		}
		for (const [diagName, diagMits] of mitByDiag) {
			lines.push(
				`### ${diagName}`,
				"",
				"| Element | Mitigation | Category | Status |",
				"|---------|-----------|----------|--------|",
			);
			for (const m of diagMits) {
				lines.push(
					`| ${m.element_id} | ${m.mitigation_name} | ${pyStr(m.category)} | ${m.status} |`,
				);
			}
			lines.push("");
		}
	} else {
		lines.push("_No mitigations recorded._\n");
	}

	lines.push("---", "_Exported from SalvaThreat_");
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// security-status
// ---------------------------------------------------------------------------

export interface SecurityStatusOptions {
	failOnCritical: boolean;
	failOnUnmitigatedHigh: boolean;
	minMitigationRatio: number | null;
}

export function securityStatusPayload(
	product: ProductForExport,
	threats: ThreatExportRow[],
	mitigations: MitigationExportRow[],
	opts: SecurityStatusOptions,
) {
	const total = threats.length;
	const bySev = {
		critical: threats.filter((t) => t.severity === "critical").length,
		high: threats.filter((t) => t.severity === "high").length,
		medium: threats.filter((t) => t.severity === "medium").length,
		low: threats.filter((t) => t.severity === "low").length,
		unscored: threats.filter((t) => !t.severity).length,
	};
	const mitigatedCount = threats.filter((t) => t.status === "mitigated").length;
	const activeMits = mitigations.filter(
		(m) => m.status === "implemented" || m.status === "verified",
	).length;
	const ratio = total
		? Math.round((mitigatedCount / total) * 10000) / 10000
		: 1.0;

	const mitigatedElementIds = new Set(
		mitigations
			.filter((m) => m.status === "implemented" || m.status === "verified")
			.map((m) => m.element_id),
	);
	const unmitigatedHigh = threats.filter(
		(t) =>
			(t.severity === "high" || t.severity === "critical") &&
			t.status !== "mitigated" &&
			!mitigatedElementIds.has(t.element_id),
	);

	const failures: string[] = [];
	if (opts.failOnCritical && bySev.critical > 0) {
		failures.push(
			`${bySev.critical} critical threat(s) require immediate attention`,
		);
	}
	if (opts.failOnUnmitigatedHigh && unmitigatedHigh.length > 0) {
		failures.push(
			`${unmitigatedHigh.length} high/critical threat(s) have no active mitigation`,
		);
	}
	if (opts.minMitigationRatio !== null && ratio < opts.minMitigationRatio) {
		failures.push(
			`Mitigation ratio ${formatPercent(ratio)} is below required threshold ${formatPercent(opts.minMitigationRatio)}`,
		);
	}

	return {
		product_id: product.id,
		product_name: product.name,
		generated_at: isoOffset(new Date()),
		thresholds: {
			fail_on_critical: opts.failOnCritical,
			fail_on_unmitigated_high: opts.failOnUnmitigatedHigh,
			min_mitigation_ratio: opts.minMitigationRatio,
		},
		summary: {
			total_threats: total,
			by_severity: bySev,
			total_mitigations: mitigations.length,
			active_mitigations: activeMits,
			mitigated_threats: mitigatedCount,
			mitigation_ratio: ratio,
		},
		pass: failures.length === 0,
		failures,
	};
}

/** Port of Python's `{value:.0%}` format spec. */
function formatPercent(value: number): string {
	return `${Math.round(value * 100)}%`;
}
