/** Port of the request/response models declared inline in `backend/app/routers/integrations.py`. */
import { z } from "zod";

export const JiraConfigInSchema = z.object({
	jira_url: z.string(),
	jira_email: z.string(),
	jira_token: z.string(),
	jira_project_key: z.string(),
});

export const JiraIssueInSchema = z.object({
	summary: z.string(),
	description: z.string(),
	issue_type: z.string().default("Bug"),
	priority: z.string().default("Medium"),
	// Accepted and validated, but never read anywhere in
	// `create_jira_issue` (backend/app/routers/integrations.py) — dead field,
	// same class of quirk as `search.py`'s unused `limit` query param
	// (docs/bun-migration-findings.md finding #13). Ported as-is.
	threat_id: z.number().int().nullable().optional().default(null),
	project_key: z.string().nullable().optional().default(null),
});

/** Row shape needed to serialize a Jira config — a Prisma `user_integrations` row. */
export interface UserIntegrationRow {
	jira_url: string | null;
	jira_email: string | null;
	jira_token_encrypted: string | null;
	jira_project_key: string | null;
}

/**
 * Field order matches `JiraConfigOut` declaration order exactly:
 * jira_url, jira_email, jira_token_masked, jira_project_key, configured.
 *
 * `configured` is always recomputed from the row's fields — mirrors
 * `get_jira_config`. `save_jira_config` instead always passes `true`
 * (it just wrote all four fields), see `routers/integrations.ts`.
 */
export function serializeJiraConfig(row: UserIntegrationRow | null) {
	if (!row) {
		return {
			jira_url: null,
			jira_email: null,
			jira_token_masked: "****",
			jira_project_key: null,
			configured: false,
		};
	}
	return {
		jira_url: row.jira_url,
		jira_email: row.jira_email,
		jira_token_masked: "****",
		jira_project_key: row.jira_project_key,
		configured: Boolean(
			row.jira_url && row.jira_email && row.jira_token_encrypted,
		),
	};
}

/** Raw shape of a single entry in Jira's `GET /rest/api/3/project` response. */
export interface RawJiraProject {
	key?: string;
	name?: string;
	projectTypeKey?: string;
}

/** Field order matches `JiraProjectOut` declaration order exactly: key, name, project_type. */
export function serializeJiraProject(p: RawJiraProject) {
	return {
		key: p.key ?? "",
		name: p.name ?? "",
		project_type: p.projectTypeKey ?? "",
	};
}

/** Field order matches `JiraIssueOut` declaration order exactly: key, url. */
export function serializeJiraIssue(key: string, url: string) {
	return { key, url };
}
