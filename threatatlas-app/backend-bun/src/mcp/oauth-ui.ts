/**
 * Port of `backend/app/routers/mcp_oauth_ui.py` — the first-party browser
 * login/consent page for the /mcp OAuth 2.1 flow. `oauth-provider.ts`'s
 * `authorize()` stashes the validated authorization request in a
 * `mcp_pending_authorizations` row and redirects the browser here instead of
 * to a third-party IdP — this is what lets "click Connect in your MCP
 * client" end with "logged into ThreatAtlas", nothing to copy.
 *
 * Python holds the logged-in user id in Starlette's `SessionMiddleware`
 * cookie; ported here as its own small signed cookie (`mcp_oauth_session`,
 * scoped to `/oauth`) rather than a general-purpose session store, since
 * nothing else in this flow needs one — same reasoning as the OIDC login
 * flow's state/nonce cookie in `src/routers/auth.ts`.
 *
 * The markup below is copied verbatim from the Python source (down to the
 * inline CSS custom properties) so this page isn't visually distinct from
 * the app's own login page mid-OAuth-flow.
 */
import { Hono } from "hono";
import { getSignedCookie, setSignedCookie } from "hono/cookie";
import { verifyPassword } from "../auth/password";
import { settings } from "../config";
import { prisma } from "../database";
import type { AppEnv } from "../hono-env";
import { AUTH_CODE_TTL_MS, randomToken } from "./oauth-provider";

export const mcpOauthUiRouter = new Hono<AppEnv>();

const SESSION_COOKIE = "mcp_oauth_session";

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

const NETWORK_ICON = `
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24"
     fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="16" y="16" width="6" height="6" rx="1"/>
  <rect x="2" y="16" width="6" height="6" rx="1"/>
  <rect x="9" y="2" width="6" height="6" rx="1"/>
  <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/>
  <path d="M12 12V8"/>
</svg>
`;

const ALERT_ICON = `
<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
     fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
     style="flex-shrink:0">
  <circle cx="12" cy="12" r="10"/>
  <line x1="12" y1="8" x2="12" y2="12"/>
  <line x1="12" y1="16" x2="12.01" y2="16"/>
</svg>
`;

const PAGE_STYLES = `
:root {
  --background: #faf9f7;
  --foreground: #000000;
  --card: #ffffff;
  --card-foreground: #000000;
  --primary: #01418d;
  --primary-foreground: #ffffff;
  --muted: #eee9df;
  --muted-foreground: #9f9b93;
  --destructive: #e84c56;
  --destructive-foreground: #ffffff;
  --border: #dad4c8;
  --input: #dad4c8;
  --ring: #01418d;
  --font-sans: 'Plus Jakarta Sans Variable', 'Plus Jakarta Sans', ui-sans-serif, system-ui, -apple-system, Arial, sans-serif;
  --shadow-lg: rgba(0,0,0,0.12) 0px 2px 4px, rgba(0,0,0,0.06) 0px -1px 2px inset, rgba(0,0,0,0.06) 0px -0.5px 1px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --background: #1a1916;
    --foreground: #faf9f7;
    --card: #242320;
    --card-foreground: #faf9f7;
    --primary: #3bd3fd;
    --primary-foreground: #000000;
    --muted: #1f1e1b;
    --muted-foreground: #9f9b93;
    --destructive: #fc7981;
    --destructive-foreground: #000000;
    --border: #3a3835;
    --input: #3a3835;
    --ring: #3bd3fd;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: linear-gradient(to bottom right, var(--background), color-mix(in srgb, var(--muted) 40%, var(--background)), var(--background));
  color: var(--foreground);
  font-family: var(--font-sans);
  line-height: 1.5;
}
.card {
  width: 100%;
  max-width: 26rem;
  background: var(--card);
  color: var(--card-foreground);
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: 1rem;
  box-shadow: var(--shadow-lg);
  animation: fadeInUp 0.4s ease-out both;
}
.card-header { text-align: center; padding: 2rem 2rem 1.5rem; }
.card-content { padding: 0 2rem 2rem; }
.icon-badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 4rem;
  height: 4rem;
  margin: 0 auto 1rem;
  border-radius: 1rem;
  background: linear-gradient(to bottom right, var(--primary), color-mix(in srgb, var(--primary) 80%, transparent));
  color: var(--primary-foreground);
  box-shadow: var(--shadow-lg);
}
h1.title {
  margin: 0;
  font-size: 1.875rem;
  font-weight: 800;
  letter-spacing: -0.02em;
}
p.subtitle { margin: 0.5rem 0 0; color: var(--muted-foreground); font-size: 1rem; }
form { display: flex; flex-direction: column; gap: 1.25rem; }
.field { display: flex; flex-direction: column; gap: 0.5rem; }
label { font-size: 0.875rem; font-weight: 600; }
input[type="email"], input[type="password"] {
  height: 2.75rem;
  width: 100%;
  padding: 0 0.75rem;
  font-size: 0.9375rem;
  font-family: inherit;
  color: var(--foreground);
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: 0.5rem;
  outline: none;
  transition: border-color 0.15s ease;
}
input[type="email"]:focus, input[type="password"]:focus {
  border-color: var(--ring);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ring) 25%, transparent);
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  width: 100%;
  height: 2.75rem;
  border-radius: 0.5rem;
  border: 1px solid transparent;
  font-size: 0.9375rem;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.15s ease;
}
.btn-primary {
  background: var(--primary);
  color: var(--primary-foreground);
  box-shadow: var(--shadow-lg);
}
.btn-primary:hover { background: color-mix(in srgb, var(--primary) 80%, transparent); }
.btn-outline {
  background: var(--background);
  color: var(--foreground);
  border-color: color-mix(in srgb, var(--border) 60%, transparent);
}
.btn-outline:hover { background: var(--muted); }
.btn-row { display: flex; gap: 0.5rem; }
.btn-row .btn { width: auto; flex: 1; }
.alert-error {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  font-size: 0.875rem;
  color: var(--destructive);
  background: color-mix(in srgb, var(--destructive) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--destructive) 20%, transparent);
  border-radius: 0.5rem;
  padding: 0.875rem;
}
.footnote { margin-top: 1.5rem; text-align: center; font-size: 0.875rem; color: var(--muted-foreground); }
.footnote strong { color: var(--foreground); }
@keyframes fadeInUp {
  from { opacity: 0; transform: translateY(16px) scale(0.98); }
  to   { opacity: 1; transform: translateY(0) scale(1); }
}
`;

function shell(title: string, body: string): string {
	return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>${PAGE_STYLES}</style>
</head>
<body>
  <div class="card">
    ${body}
  </div>
</body>
</html>`;
}

async function loadPending(req: string) {
	const pending = await prisma.mcp_pending_authorizations.findUnique({
		where: { id: req },
	});
	if (!pending || pending.expires_at < new Date()) return null;
	return pending;
}

function expiredResponse(): Response {
	const body = `
    <div class="card-header">
      <div class="icon-badge">${NETWORK_ICON}</div>
      <h1 class="title">Link expired</h1>
      <p class="subtitle">This authorization request has expired. Please retry from your MCP client.</p>
    </div>
    `;
	return new Response(shell("ThreatAtlas — Expired", body), {
		status: 400,
		headers: { "Content-Type": "text/html; charset=utf-8" },
	});
}

function loginPage(req: string, error?: string): string {
	const reqAttr = escapeHtml(req);
	const errorHtml = error
		? `<div class="alert-error">${ALERT_ICON}<span>${escapeHtml(error)}</span></div>`
		: "";
	const body = `
    <div class="card-header">
      <div class="icon-badge">${NETWORK_ICON}</div>
      <h1 class="title">OWASP ThreatAtlas</h1>
      <p class="subtitle">Sign in to connect your MCP client</p>
    </div>
    <div class="card-content">
      <form method="post" action="/oauth/login">
        <input type="hidden" name="req" value="${reqAttr}" />
        <div class="field">
          <label for="email">Email</label>
          <input id="email" type="email" name="email" placeholder="you@example.com" required autofocus />
        </div>
        <div class="field">
          <label for="password">Password</label>
          <input id="password" type="password" name="password" placeholder="Enter your password" required />
        </div>
        ${errorHtml}
        <button type="submit" class="btn btn-primary">Sign In</button>
      </form>
    </div>
    `;
	return shell("ThreatAtlas — Sign in", body);
}

function consentPage(
	req: string,
	client: { client_name: string | null; client_id: string } | null,
	user: { email: string },
): string {
	const reqAttr = escapeHtml(req);
	const clientLabel = escapeHtml(
		(client?.client_name || client?.client_id) ?? "An application",
	);
	const userEmail = escapeHtml(user.email);
	const body = `
    <div class="card-header">
      <div class="icon-badge">${NETWORK_ICON}</div>
      <h1 class="title">Authorize access</h1>
      <p class="subtitle"><strong>${clientLabel}</strong> wants to access your ThreatAtlas account
      (<strong>${userEmail}</strong>).</p>
    </div>
    <div class="card-content">
      <form method="post" action="/oauth/consent">
        <input type="hidden" name="req" value="${reqAttr}" />
        <div class="btn-row">
          <button type="submit" name="action" value="deny" class="btn btn-outline">Deny</button>
          <button type="submit" name="action" value="approve" class="btn btn-primary">Approve</button>
        </div>
      </form>
    </div>
    `;
	return shell("ThreatAtlas — Authorize", body);
}

function html(body: string, status = 200): Response {
	return new Response(body, {
		status,
		headers: { "Content-Type": "text/html; charset=utf-8" },
	});
}

function constructRedirectUri(
	base: string,
	params: Record<string, string | undefined | null>,
): string {
	const url = new URL(base);
	for (const [k, v] of Object.entries(params)) {
		if (v !== undefined && v !== null) url.searchParams.append(k, v);
	}
	return url.toString();
}

mcpOauthUiRouter.get("/oauth/login", async (c) => {
	const req = c.req.query("req") ?? "";
	const pending = await loadPending(req);
	if (!pending) return expiredResponse();

	const userId = await getSignedCookie(c, settings.secretKey, SESSION_COOKIE);
	if (userId) {
		const user = await prisma.users.findFirst({
			where: { id: Number(userId), is_active: true },
		});
		if (user) {
			const client = await prisma.mcp_oauth_clients.findUnique({
				where: { client_id: pending.client_id },
			});
			return html(consentPage(req, client, user));
		}
	}
	return html(loginPage(req));
});

mcpOauthUiRouter.post("/oauth/login", async (c) => {
	const form = new URLSearchParams(await c.req.text());
	const req = form.get("req") ?? "";
	const email = form.get("email") ?? "";
	const password = form.get("password") ?? "";

	const pending = await loadPending(req);
	if (!pending) return expiredResponse();

	const user = await prisma.users.findUnique({ where: { email } });
	if (
		!user?.hashed_password ||
		!(await verifyPassword(password, user.hashed_password)) ||
		!user.is_active
	) {
		return html(loginPage(req, "Incorrect email or password"), 401);
	}

	await setSignedCookie(
		c,
		SESSION_COOKIE,
		String(user.id),
		settings.secretKey,
		{
			httpOnly: true,
			sameSite: "Lax",
			secure: !settings.debug,
			path: "/oauth",
			maxAge: 1800,
		},
	);

	const client = await prisma.mcp_oauth_clients.findUnique({
		where: { client_id: pending.client_id },
	});
	return html(consentPage(req, client, user));
});

mcpOauthUiRouter.post("/oauth/consent", async (c) => {
	const form = new URLSearchParams(await c.req.text());
	const req = form.get("req") ?? "";
	const action = form.get("action") ?? "";

	const pending = await loadPending(req);
	if (!pending) return expiredResponse();

	const userId = await getSignedCookie(c, settings.secretKey, SESSION_COOKIE);
	const user = userId
		? await prisma.users.findFirst({
				where: { id: Number(userId), is_active: true },
			})
		: null;
	if (!user) {
		return c.redirect(`/oauth/login?req=${encodeURIComponent(req)}`, 303);
	}

	const redirectUri = pending.redirect_uri;
	const state = pending.state;

	if (action !== "approve") {
		await prisma.mcp_pending_authorizations
			.delete({ where: { id: pending.id } })
			.catch(() => {});
		return c.redirect(
			constructRedirectUri(redirectUri, {
				error: "access_denied",
				state: state ?? undefined,
			}),
			302,
		);
	}

	const code = randomToken(32);
	await prisma.mcp_authorization_codes.create({
		data: {
			code,
			client_id: pending.client_id,
			subject: String(user.id),
			redirect_uri: redirectUri,
			redirect_uri_provided_explicitly:
				pending.redirect_uri_provided_explicitly,
			scopes: pending.scopes as string[],
			code_challenge: pending.code_challenge,
			resource: pending.resource,
			expires_at: new Date(Date.now() + AUTH_CODE_TTL_MS),
		},
	});
	await prisma.mcp_pending_authorizations
		.delete({ where: { id: pending.id } })
		.catch(() => {});

	return c.redirect(
		constructRedirectUri(redirectUri, { code, state: state ?? undefined }),
		302,
	);
});
