/**
 * Port of the response dict built by `_build_approval_item` in
 * `backend/app/routers/approvals.py`. The Python router has no declared
 * `response_model` for these endpoints — FastAPI just serializes the plain
 * `dict` it returns, so the JSON key order below matches the dict literal's
 * insertion order exactly, not a Pydantic schema.
 */

/** Row shape needed to serialize an approval item — a Prisma `diagram_threats` row with relations loaded. */
export interface ApprovalDiagramThreatRow {
	id: number;
	element_id: string;
	diagram_id: number;
	accepted_at: Date | null;
	acceptance_justification: string | null;
	acceptance_review_date: Date | null;
	acceptance_review_status: string | null;
	acceptance_review_note: string | null;
	acceptance_reviewed_at: Date | null;
	threats: { name: string; category: string | null } | null;
	diagrams: {
		name: string;
		products: { id: number; name: string } | null;
	} | null;
}

/** Key order matches `_build_approval_item`'s dict literal exactly. */
export function serializeApprovalItem(
	dt: ApprovalDiagramThreatRow,
	acceptedByName: string,
) {
	const diagram = dt.diagrams;
	const product = diagram ? diagram.products : null;
	const threat = dt.threats;

	return {
		id: dt.id,
		diagram_threat_id: dt.id,
		threat_name: threat ? threat.name : "Unknown",
		category: threat ? threat.category : null,
		element_id: dt.element_id,
		diagram_id: dt.diagram_id,
		diagram_name: diagram ? diagram.name : null,
		product_id: product ? product.id : null,
		product_name: product ? product.name : null,
		accepted_by_name: acceptedByName,
		accepted_at: dt.accepted_at ? dt.accepted_at.toISOString() : null,
		acceptance_justification: dt.acceptance_justification,
		acceptance_review_date: dt.acceptance_review_date
			? dt.acceptance_review_date.toISOString()
			: null,
		acceptance_review_status: dt.acceptance_review_status,
		acceptance_review_note: dt.acceptance_review_note,
		acceptance_reviewed_at: dt.acceptance_reviewed_at
			? dt.acceptance_reviewed_at.toISOString()
			: null,
	};
}
