/**
 * Port of `backend/app/routers/integrations.py` — JIRA integration
 * endpoints, per-user config storage and issue creation.
 *
 * NOTE on permissions: every endpoint in the Python source depends only on
 * `get_current_user` (being logged in) — there is no `require_admin` or
 * `require_standard_or_admin` anywhere in this file, not even on the
 * mutating endpoints (`PUT`/`DELETE /jira`, `POST /jira/test`,
 * `POST /jira/issues`). A `read_only` user can save Jira credentials under
 * their own account and create real Jira issues from them. Same class of
 * quirk as docs/bun-migration-findings.md findings #10/#17 (missing
 * write-role check) — ported as-is per migration rule 6, logged as a new
 * finding rather than fixed here.
 *
 * NOTE on scope: the config is strictly per-`current_user.id` — there is no
 * admin-visibility angle. `_get_or_none` always filters on
 * `UserIntegration.user_id == user_id` where `user_id` is always
 * `current_user.id`; no endpoint lets one user read/list another user's
 * Jira config, admin or not.
 *
 * NOTE on encryption: uses `encryptApiKey`/`decryptApiKey` from
 * `../ai/encryption` (the PBKDF2-keyed Fernet variant also used for AI
 * provider keys), NOT `../auth/secrets` (the SHA-256-keyed variant used for
 * OIDC/LDAP secrets) — confirmed by reading the Python import
 * (`from app.ai.encryption import encrypt_api_key, decrypt_api_key`) and by
 * decrypting a real token from the shared DB. See `../ai/encryption.ts`'s
 * module comment and docs/bun-migration-findings.md.
 */

import { Hono } from "hono";
import { decryptApiKey, encryptApiKey } from "../ai/encryption";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	JiraConfigInSchema,
	JiraIssueInSchema,
	type RawJiraProject,
	serializeJiraConfig,
	serializeJiraIssue,
	serializeJiraProject,
	type UserIntegrationRow,
} from "../schemas/integration";
import { parseJsonBody } from "../validate";

export const integrationsRouter = new Hono<AppEnv>();
integrationsRouter.use("*", requireAuth);

// ── Helpers ────────────────────────────────────────────────────────────────────

async function getOrNone(userId: number) {
	return prisma.user_integrations.findFirst({
		where: { user_id: userId, type: "jira" },
	});
}

function basicAuthHeader(email: string, token: string): string {
	const credentials = Buffer.from(`${email}:${token}`, "utf-8").toString(
		"base64",
	);
	return `Basic ${credentials}`;
}

/** Wrap plain text in Atlassian Document Format (ADF) for JIRA v3 API. */
function adfDescription(text: string) {
	return {
		type: "doc",
		version: 1,
		content: [
			{
				type: "paragraph",
				content: [{ type: "text", text }],
			},
		],
	};
}

/** Fetch with a timeout, translating network/timeout failures into the same 502 shape as Python's `httpx.RequestError` handler. */
async function jiraFetch(
	url: string,
	init: RequestInit,
	timeoutMs: number,
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await fetch(url, { ...init, signal: controller.signal });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		throw new HttpError(502, `Could not reach JIRA: ${message}`);
	} finally {
		clearTimeout(timer);
	}
}

function requireConfigured(
	row: Awaited<ReturnType<typeof getOrNone>>,
): asserts row is NonNullable<typeof row> & { jira_token_encrypted: string } {
	if (!row?.jira_token_encrypted) {
		throw new HttpError(400, "No JIRA integration configured");
	}
}

// ── Routes ─────────────────────────────────────────────────────────────────────

integrationsRouter.get("/jira", async (c) => {
	const user = getCurrentUser(c);
	const row = await getOrNone(user.id);
	return c.json(serializeJiraConfig(row as UserIntegrationRow | null));
});

integrationsRouter.put("/jira", async (c) => {
	const user = getCurrentUser(c);
	const body = await parseJsonBody(c, JiraConfigInSchema);

	const encrypted = encryptApiKey(body.jira_token);
	const jiraUrl = body.jira_url.replace(/\/+$/, "");
	const jiraProjectKey = body.jira_project_key.toUpperCase();

	const existing = await getOrNone(user.id);
	let row: UserIntegrationRow;
	if (existing) {
		row = await prisma.user_integrations.update({
			where: { id: existing.id },
			data: {
				jira_url: jiraUrl,
				jira_email: body.jira_email,
				jira_token_encrypted: encrypted,
				jira_project_key: jiraProjectKey,
			},
		});
	} else {
		row = await prisma.user_integrations.create({
			data: {
				user_id: user.id,
				type: "jira",
				jira_url: jiraUrl,
				jira_email: body.jira_email,
				jira_token_encrypted: encrypted,
				jira_project_key: jiraProjectKey,
			},
		});
	}

	// `save_jira_config` always reports `configured: true` unconditionally —
	// unlike `get_jira_config`, it doesn't recompute it from the row.
	return c.json({ ...serializeJiraConfig(row), configured: true });
});

integrationsRouter.delete("/jira", async (c) => {
	const user = getCurrentUser(c);
	const row = await getOrNone(user.id);
	if (!row) {
		throw new HttpError(404, "No JIRA integration configured");
	}
	await prisma.user_integrations.delete({ where: { id: row.id } });
	return c.body(null, 204);
});

integrationsRouter.post("/jira/test", async (c) => {
	const user = getCurrentUser(c);
	const row = await getOrNone(user.id);
	requireConfigured(row);

	const token = decryptApiKey(row.jira_token_encrypted);
	const authHeader = basicAuthHeader(row.jira_email ?? "", token);
	const url = `${row.jira_url}/rest/api/3/myself`;

	const resp = await jiraFetch(
		url,
		{ headers: { Authorization: authHeader } },
		10_000,
	);
	if (resp.status === 200) {
		const data = (await resp.json()) as {
			displayName?: string;
			emailAddress?: string;
		};
		return c.json({
			ok: true,
			display_name: data.displayName ?? "",
			email: data.emailAddress ?? "",
		});
	}
	const text = await resp.text();
	throw new HttpError(
		400,
		`JIRA returned ${resp.status}: ${text.slice(0, 200)}`,
	);
});

integrationsRouter.get("/jira/projects", async (c) => {
	const user = getCurrentUser(c);
	const row = await getOrNone(user.id);
	requireConfigured(row);

	const token = decryptApiKey(row.jira_token_encrypted);
	const authHeader = basicAuthHeader(row.jira_email ?? "", token);
	const url = `${row.jira_url}/rest/api/3/project?maxResults=100&orderBy=name`;

	const resp = await jiraFetch(
		url,
		{ headers: { Authorization: authHeader } },
		15_000,
	);
	if (resp.status === 200) {
		const raw = (await resp.json()) as RawJiraProject[];
		return c.json(raw.filter((p) => p.key).map(serializeJiraProject));
	}
	const text = await resp.text();
	throw new HttpError(
		400,
		`JIRA returned ${resp.status}: ${text.slice(0, 200)}`,
	);
});

integrationsRouter.post("/jira/issues", async (c) => {
	const user = getCurrentUser(c);
	const body = await parseJsonBody(c, JiraIssueInSchema);

	const row = await getOrNone(user.id);
	requireConfigured(row);

	const token = decryptApiKey(row.jira_token_encrypted);
	const authHeader = basicAuthHeader(row.jira_email ?? "", token);
	const url = `${row.jira_url}/rest/api/3/issue`;

	// Honour per-call project_key override; fall back to the stored integration default.
	const resolvedProjectKey =
		(body.project_key ?? "").trim().toUpperCase() || row.jira_project_key;
	if (!resolvedProjectKey) {
		throw new HttpError(
			400,
			"No Jira project key configured. Set one in your Jira integration settings.",
		);
	}

	const requestBody = {
		fields: {
			project: { key: resolvedProjectKey },
			summary: body.summary,
			description: adfDescription(body.description),
			issuetype: { name: body.issue_type },
			priority: { name: body.priority },
		},
	};

	const resp = await jiraFetch(
		url,
		{
			method: "POST",
			body: JSON.stringify(requestBody),
			headers: {
				Authorization: authHeader,
				"Content-Type": "application/json",
			},
		},
		15_000,
	);
	if (resp.status === 200 || resp.status === 201) {
		const data = (await resp.json()) as { key?: string };
		const issueKey = data.key ?? "";
		const issueUrl = `${row.jira_url}/browse/${issueKey}`;
		return c.json(serializeJiraIssue(issueKey, issueUrl), 201);
	}
	const text = await resp.text();
	throw new HttpError(
		400,
		`JIRA returned ${resp.status}: ${text.slice(0, 400)}`,
	);
});
