/** Port of the request/response shapes used by `backend/app/routers/attack.py`. */
import { z } from "zod";
import type { AttackTechnique } from "../data/attack-techniques";
import { TECHNIQUES_BY_ID } from "../data/attack-techniques";

/** Port of `AttachTechniqueRequest` (a local `BaseModel` in `attack.py`, not `schemas/`). */
export const AttachTechniqueRequestSchema = z.object({
	technique_id: z.string(),
});

/**
 * Catalog entry for a stored mapping; tolerates technique ids no longer in
 * the catalog (port of `attack.py::_technique_payload`).
 */
export function techniquePayload(techniqueId: string):
	| AttackTechnique
	| {
			technique_id: string;
			name: string;
			tactic: null;
			url: null;
			description: null;
	  } {
	return (
		TECHNIQUES_BY_ID[techniqueId] ?? {
			technique_id: techniqueId,
			name: techniqueId,
			tactic: null,
			url: null,
			description: null,
		}
	);
}
