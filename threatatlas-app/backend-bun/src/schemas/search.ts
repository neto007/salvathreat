/**
 * Port of the response shape built inline in `backend/app/routers/search.py`
 * (the Python router has no Pydantic schema — it returns plain dicts — so
 * these interfaces exist purely to document field order for the serializer
 * in `routers/search.ts`, same role a Pydantic model would normally play).
 */

export interface SearchProductResult {
	id: number;
	name: string;
	description: string | null;
	type: "product";
}

export interface SearchDiagramResult {
	id: number;
	name: string;
	product_id: number;
	product_name: string;
	type: "diagram";
}

export interface SearchThreatResult {
	id: number;
	name: string;
	category: string | null;
	framework_name: string;
	type: "threat";
}

export interface SearchMitigationResult {
	id: number;
	name: string;
	category: string | null;
	type: "mitigation";
}

export interface GlobalSearchResponse {
	products: SearchProductResult[];
	diagrams: SearchDiagramResult[];
	threats: SearchThreatResult[];
	mitigations: SearchMitigationResult[];
}
