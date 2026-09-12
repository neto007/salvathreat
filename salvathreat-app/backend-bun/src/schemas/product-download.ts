/**
 * Types + query-param parsing for `backend/app/routers/product_downloads.py`.
 *
 * There are no request/response Pydantic models in the Python source for
 * this router (every endpoint returns a raw `Response`/dict), so this file
 * only carries: (1) the Prisma row shape the export helpers need, and (2)
 * hand-rolled parsers for the `security-status` query params that reproduce
 * FastAPI/Pydantic's exact `bool`/`float` coercion and 422 error shape
 * (captured live — see docs/bun-migration-findings.md).
 */
import type { Prisma } from "@prisma/client";
import { HttpError } from "../errors";

/** Matches the `joinedload(...)` chain in `_load_product`. */
export const productForExportInclude = {
	include: {
		diagrams: {
			include: {
				diagram_threats: { include: { threats: true } },
				diagram_mitigations: { include: { mitigations: true } },
			},
		},
		product_collaborators: true,
	},
} as const;

export type ProductForExport = Prisma.productsGetPayload<
	typeof productForExportInclude
>;
export type DiagramForExport = ProductForExport["diagrams"][number];

/** Row shape produced by `_threats_mitigations_rows`'s first tuple element. */
export interface ThreatExportRow {
	diagram: string;
	diagram_threat_id: number;
	element_id: string;
	element_name: string;
	element_type: string;
	threat_name: string;
	category: string | null;
	description: string | null;
	status: string;
	severity: string | null;
	likelihood: number | null;
	impact: number | null;
	risk_score: number | null;
	comments: string;
}

/** Row shape produced by `_threats_mitigations_rows`'s second tuple element. */
export interface MitigationExportRow {
	diagram: string;
	element_id: string;
	element_name: string;
	element_type: string;
	mitigation_name: string;
	category: string | null;
	description: string | null;
	status: string;
	linked_threat_id: number | null;
	comments: string;
}

const TRUE_VALUES = new Set(["1", "true", "yes", "on", "y", "t"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off", "n", "f"]);

/**
 * Port of FastAPI/Pydantic's `bool` `Query(default=...)` coercion. Accepted
 * values confirmed live against the Python backend: `1/0`, `true/false`,
 * `yes/no`, `on/off`, `y/n`, `t/f` (case-insensitive); anything else is a
 * 422 `bool_parsing`.
 */
export function parseBoolQueryParam(
	name: string,
	raw: string | undefined,
	defaultValue: boolean,
): boolean {
	if (raw === undefined) return defaultValue;
	const lower = raw.toLowerCase();
	if (TRUE_VALUES.has(lower)) return true;
	if (FALSE_VALUES.has(lower)) return false;
	throw new HttpError(422, [
		{
			type: "bool_parsing",
			loc: ["query", name],
			msg: "Input should be a valid boolean, unable to interpret input",
			input: raw,
		},
	]);
}

const FLOAT_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Port of FastAPI/Pydantic's `float | None` `Query(default=None)` coercion.
 * No `ge`/`le` bounds on `min_mitigation_ratio` in the Python source, so any
 * parseable float is accepted; a non-numeric string is a 422 `float_parsing`
 * (shape confirmed live).
 */
export function parseOptionalFloatQueryParam(
	name: string,
	raw: string | undefined,
): number | null {
	if (raw === undefined) return null;
	if (!FLOAT_RE.test(raw.trim())) {
		throw new HttpError(422, [
			{
				type: "float_parsing",
				loc: ["query", name],
				msg: "Input should be a valid number, unable to parse string as a number",
				input: raw,
			},
		]);
	}
	return Number(raw);
}
