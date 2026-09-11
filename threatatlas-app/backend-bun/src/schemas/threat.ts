/**
 * Port of the base `Threat*` classes in `backend/app/schemas/threat.py`
 * (`ThreatBase`, `ThreatCreate`, `ThreatUpdate`, `Threat`).
 *
 * The `DiagramThreat*` classes from the same Python file are out of scope
 * here — they're already ported in `schemas/diagram-threat.ts` (see that
 * file's header note about embedding its own narrow `Threat` serializer
 * until this file existed).
 */
import { z } from "zod";
import { HttpError } from "../errors";

export const ThreatBaseSchema = z.object({
	name: z.string(),
	description: z.string().nullable().optional().default(null),
	category: z.string().nullable().optional().default(null),
	user_id: z.number().int().nullable().optional().default(null),
});

export const ThreatCreateSchema = ThreatBaseSchema.extend({
	framework_id: z.number().int(),
	is_custom: z.boolean().default(true),
});

/**
 * `ThreatUpdate(ThreatBase)`: `name` becomes optional and `framework_id` is
 * added. NOTE: `is_custom` is intentionally absent here (it only exists on
 * `ThreatCreate`) — a threat's custom/predefined status can't be changed via
 * `PUT`, only at creation time. Ported as-is.
 */
export const ThreatUpdateSchema = ThreatBaseSchema.extend({
	name: z.string().nullable().optional().default(null),
	framework_id: z.number().int().nullable().optional().default(null),
});

/** Row shape needed to serialize a `Threat` response — a Prisma `threats` row. */
export interface ThreatRow {
	id: number;
	name: string;
	description: string | null;
	category: string | null;
	user_id: number | null;
	framework_id: number;
	is_custom: boolean;
	is_modified: boolean;
	original_name: string | null;
	original_description: string | null;
	original_category: string | null;
	created_at: Date;
	updated_at: Date;
}

/** Field order matches `schemas/threat.py::Threat` declaration order exactly. */
export function serializeThreat(threat: ThreatRow) {
	return {
		name: threat.name,
		description: threat.description,
		category: threat.category,
		user_id: threat.user_id,
		id: threat.id,
		framework_id: threat.framework_id,
		is_custom: threat.is_custom,
		is_modified: threat.is_modified,
		original_name: threat.original_name,
		original_description: threat.original_description,
		original_category: threat.original_category,
		created_at: threat.created_at.toISOString(),
		updated_at: threat.updated_at.toISOString(),
	};
}

/**
 * FastAPI/Pydantic v2 bool query-param coercion (captured live: `?is_custom=notabool`
 * -> 422 `{"type":"bool_parsing", ...}`). Not in `utils/fastapi-params.ts` (shared,
 * owned by parallel work) to avoid colliding with it — reused by `mitigations.ts`
 * too, which has the identical `is_custom` filter.
 */
const TRUTHY = new Set(["1", "true", "yes", "on", "y", "t"]);
const FALSY = new Set(["0", "false", "no", "off", "n", "f"]);

export function parseBoolQueryParam(
	name: string,
	raw: string | undefined,
): boolean | undefined {
	if (raw === undefined) return undefined;
	const lower = raw.toLowerCase();
	if (TRUTHY.has(lower)) return true;
	if (FALSY.has(lower)) return false;
	throw new HttpError(422, [
		{
			type: "bool_parsing",
			loc: ["query", name],
			msg: "Input should be a valid boolean, unable to interpret input",
			input: raw,
		},
	]);
}
