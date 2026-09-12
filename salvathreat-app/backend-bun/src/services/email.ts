/**
 * Port of `backend/app/services/email_service.py`.
 *
 * Sends invitation / reminder / welcome emails over SMTP via `nodemailer`,
 * using the same 4 HTML templates ported to `src/templates/*.html` — Jinja's
 * `{% extends %}` / `{% block content %}...{% endblock %}` inheritance is
 * collapsed at file-authoring time into a single `{{ content }}` slot on
 * `email_base.html`; everything else in each template (markup, CSS, the
 * `{{ variable }}` placeholders actually used) is byte-identical to the
 * Python source. Only simple `{{ variable }}` substitution is implemented —
 * the only Jinja feature these 4 templates use, no loops/conditionals.
 *
 * Jinja's `Environment(..., autoescape=select_autoescape(['html', 'xml']))`
 * HTML-escapes every substituted value; `escapeHtml` reproduces that so
 * output matches byte-for-byte for any value containing `& < > " '`.
 *
 * Fidelity note (see `routers/invitations.ts`): every public function below
 * mirrors the Python source's "never raise" contract — every internal
 * exception (template load failure, SMTP connection/auth failure, etc.) is
 * caught and the function resolves to `false` instead of throwing. In
 * practice this means the `try/catch` blocks around these calls in
 * `routers/invitations.ts` can basically never observe a thrown error from
 * this module — ported as-is anyway, see the finding logged in
 * docs/bun-migration-findings.md.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import nodemailer from "nodemailer";
import { settings } from "../config";

const TEMPLATE_DIR = path.join(import.meta.dir, "..", "templates");

const templateCache = new Map<string, string>();

function loadTemplate(name: string): string {
	const cached = templateCache.get(name);
	if (cached !== undefined) return cached;
	const raw = readFileSync(path.join(TEMPLATE_DIR, name), "utf-8");
	templateCache.set(name, raw);
	return raw;
}

/** Reproduces Jinja2's `select_autoescape(['html', 'xml'])` escaping. */
function escapeHtml(value: unknown): string {
	return String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&#34;")
		.replaceAll("'", "&#39;");
}

/** Minimal `{{ variable }}` substitution — undefined keys render as `""`, same as Jinja's default `Undefined`. */
function substitute(
	template: string,
	vars: Record<string, string | number>,
): string {
	return template.replace(
		/{{\s*([a-zA-Z0-9_]+)\s*}}/g,
		(_match, key: string) => {
			if (!(key in vars)) return "";
			return escapeHtml(vars[key]);
		},
	);
}

/** Renders a content template inside `email_base.html`'s `{{ content }}` slot (the ported `{% block content %}`). */
function renderEmail(
	contentTemplateName: string,
	vars: Record<string, string | number>,
): string {
	const content = substitute(loadTemplate(contentTemplateName), vars);
	const base = loadTemplate("email_base.html");
	const title = vars.title !== undefined ? String(vars.title) : "";
	return base
		.replace("{{ title }}", escapeHtml(title))
		.replace("{{ content }}", content);
}

/** Port of `EmailService._get_role_display`. */
function getRoleDisplay(role: string): string {
	const roleNames: Record<string, string> = {
		admin: "Administrator",
		standard: "Standard User",
		read_only: "Read-Only User",
	};
	return roleNames[role] ?? pythonTitleCase(role);
}

/** Port of `EmailService._get_role_description`. */
function getRoleDescription(role: string): string {
	const descriptions: Record<string, string> = {
		admin: "Full access to all features and user management",
		standard: "Create and edit your own products and diagrams",
		read_only: "View-only access to all resources",
	};
	return descriptions[role] ?? "";
}

/**
 * Approximates Python's `str.title()` (capitalizes the first letter of each
 * run of letters, lowercases the rest) — only reachable if `role` is ever
 * something outside the `admin`/`standard`/`read_only` literal union, which
 * the Zod/Pydantic schemas don't otherwise allow.
 */
function pythonTitleCase(value: string): string {
	return value.replace(
		/[A-Za-z]+/g,
		(word) => (word[0]?.toUpperCase() ?? "") + word.slice(1).toLowerCase(),
	);
}

/** Port of `EmailService.send_invitation_reminder_email`'s `expiry_date.strftime("%B %d, %Y")`, UTC. */
function formatExpiryDate(date: Date): string {
	const months = [
		"January",
		"February",
		"March",
		"April",
		"May",
		"June",
		"July",
		"August",
		"September",
		"October",
		"November",
		"December",
	];
	const month = months[date.getUTCMonth()];
	const day = String(date.getUTCDate()).padStart(2, "0");
	return `${month} ${day}, ${date.getUTCFullYear()}`;
}

// ── SMTP transport ──────────────────────────────────────────────────────────

/**
 * Minimal shape this module actually needs from a transporter — deliberately
 * narrower than nodemailer's `Transporter["sendMail"]` (which returns the
 * full `SentMessageInfo`) so tests can inject a trivial fake without having
 * to fabricate every field of that type.
 */
interface MailTransport {
	sendMail(options: {
		from: string;
		to: string;
		subject: string;
		html: string;
	}): Promise<unknown>;
}

/**
 * Test-only seam: inject a fake transporter so tests exercise the full send
 * path (template render, `sendMail` call shape) without touching a real SMTP
 * server. Never set outside tests. Pass `null` to restore the real transport.
 */
let transporterOverride: MailTransport | null = null;
export function __setTransporterForTests(
	transporter: MailTransport | null,
): void {
	transporterOverride = transporter;
}

function getTransporter(): MailTransport {
	if (transporterOverride) return transporterOverride;
	return nodemailer.createTransport({
		host: settings.smtpHost,
		port: settings.smtpPort,
		secure: false,
		requireTLS: settings.smtpTls,
		auth:
			settings.smtpUsername && settings.smtpPassword
				? { user: settings.smtpUsername, pass: settings.smtpPassword }
				: undefined,
	});
}

/** Port of `EmailService._send_email`. Never throws — resolves `false` on any failure. */
async function sendEmail(
	toEmail: string,
	subject: string,
	htmlBody: string,
): Promise<boolean> {
	try {
		const transporter = getTransporter();
		await transporter.sendMail({
			from: `${settings.smtpFromName} <${settings.smtpFromEmail}>`,
			to: toEmail,
			subject,
			html: htmlBody,
		});
		console.info(`Email sent successfully to ${toEmail}`);
		return true;
	} catch (err) {
		console.error(
			`Failed to send email to ${toEmail}: ${err instanceof Error ? err.message : String(err)}`,
		);
		return false;
	}
}

// ── Public API — port of `EmailService`'s three `send_*` static methods ────

/** Port of `EmailService.send_invitation_email`. */
export async function sendInvitationEmail(
	email: string,
	token: string,
	inviterName: string,
	role: string,
): Promise<boolean> {
	try {
		const html = renderEmail("invitation_email.html", {
			title: "You're Invited to SalvaThreat",
			invitation_url: `${settings.frontendUrl}/accept-invitation/${token}`,
			inviter_name: inviterName,
			role_display: getRoleDisplay(role),
			role_description: getRoleDescription(role),
			expiry_days: Math.floor(settings.invitationExpireHours / 24),
		});
		return await sendEmail(email, "You're Invited to SalvaThreat 🎉", html);
	} catch (err) {
		console.error(
			`Failed to send invitation email to ${email}: ${err instanceof Error ? err.message : String(err)}`,
		);
		return false;
	}
}

/** Port of `EmailService.send_invitation_reminder_email`. */
export async function sendInvitationReminderEmail(
	email: string,
	token: string,
	inviterName: string,
	role: string,
	expiryDate: Date,
): Promise<boolean> {
	try {
		const html = renderEmail("invitation_resend_email.html", {
			title: "Reminder: SalvaThreat Invitation",
			invitation_url: `${settings.frontendUrl}/accept-invitation/${token}`,
			inviter_name: inviterName,
			role_display: getRoleDisplay(role),
			role_description: getRoleDescription(role),
			expiry_date: formatExpiryDate(expiryDate),
		});
		return await sendEmail(
			email,
			"Reminder: Your SalvaThreat Invitation",
			html,
		);
	} catch (err) {
		console.error(
			`Failed to send reminder email to ${email}: ${err instanceof Error ? err.message : String(err)}`,
		);
		return false;
	}
}

/** Port of `EmailService.send_welcome_email`. */
export async function sendWelcomeEmail(
	email: string,
	username: string,
	fullName: string | null,
	role: string,
): Promise<boolean> {
	try {
		const html = renderEmail("welcome_email.html", {
			title: "Welcome to SalvaThreat",
			user_name: fullName || username,
			username,
			email,
			role_display: getRoleDisplay(role),
			app_url: settings.frontendUrl,
		});
		return await sendEmail(email, "Welcome to SalvaThreat! 🚀", html);
	} catch (err) {
		console.error(
			`Failed to send welcome email to ${email}: ${err instanceof Error ? err.message : String(err)}`,
		);
		return false;
	}
}
