/**
 * Port of `backend/app/services/ldap_auth.py`, using `ldapts` in place of
 * `ldap3`. Same three-step flow: bind as the service account, search for
 * exactly one matching user, then bind again as that user's DN with the
 * submitted password to actually verify the credential.
 */
import { Client, Filter } from "ldapts";
import { decryptSecret } from "../auth/secrets";

export class LDAPAuthenticationError extends Error {}
export class LDAPUnavailableError extends Error {}

export interface LDAPIdentity {
	dn: string;
	username: string;
	email: string;
	fullName: string;
}

export interface LDAPProviderConfig {
	host: string;
	port: number;
	encryption: string; // "simple_tls" (LDAPS) | "start_tls" | "none"
	verify_cert: boolean;
	bind_dn: string;
	bind_password_encrypted: string;
	user_base_dn: string;
	user_filter: string;
	username_attribute: string;
	email_attribute: string;
	display_name_attribute: string;
	active_directory: boolean;
}

function clientUrl(provider: LDAPProviderConfig): string {
	const scheme = provider.encryption === "simple_tls" ? "ldaps" : "ldap";
	return `${scheme}://${provider.host}:${provider.port}`;
}

/**
 * `tlsOptions` must be omitted entirely for a plain `ldap://` connection —
 * found live: merely *passing* `tlsOptions` (even `undefined` inline, since
 * that still creates the object key) makes `ldapts` attempt a TLS
 * handshake regardless of scheme, which a plaintext OpenLDAP test server
 * then resets with ECONNRESET. Only `ldaps://` (and `startTLS()`, called
 * separately below) should ever see this option.
 */
function makeClient(provider: LDAPProviderConfig): Client {
	const isLdaps = provider.encryption === "simple_tls";
	return new Client({
		url: clientUrl(provider),
		connectTimeout: 10_000,
		timeout: 10_000,
		...(isLdaps
			? {
					tlsOptions: provider.verify_cert
						? undefined
						: { rejectUnauthorized: false },
				}
			: {}),
	});
}

async function bindAsService(provider: LDAPProviderConfig): Promise<Client> {
	const client = makeClient(provider);
	try {
		if (provider.encryption === "start_tls") {
			await client.startTLS(
				provider.verify_cert ? undefined : { rejectUnauthorized: false },
			);
		}
		await client.bind(
			provider.bind_dn,
			decryptSecret(provider.bind_password_encrypted),
		);
		return client;
	} catch (err) {
		await client.unbind().catch(() => {});
		throw new LDAPUnavailableError(
			"Could not bind to the configured LDAP directory",
		);
	}
}

function first(
	attributes: Record<string, unknown>,
	name: string,
): string | null {
	let value = attributes[name];
	if (Array.isArray(value)) value = value.length > 0 ? value[0] : null;
	if (value === null || value === undefined) return null;
	const text = String(value).trim();
	return text || null;
}

export async function testLdapConnection(
	provider: LDAPProviderConfig,
): Promise<void> {
	const client = await bindAsService(provider);
	try {
		const { searchEntries } = await client.search(provider.user_base_dn, {
			scope: "base",
			filter: "(objectClass=*)",
			attributes: [],
		});
		if (searchEntries.length === 0) {
			throw new LDAPUnavailableError("LDAP user base DN is not readable");
		}
	} catch (err) {
		if (err instanceof LDAPUnavailableError) throw err;
		throw new LDAPUnavailableError("LDAP user base DN query failed");
	} finally {
		await client.unbind().catch(() => {});
	}
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function authenticateLdapUser(
	provider: LDAPProviderConfig,
	username: string,
	password: string,
): Promise<LDAPIdentity> {
	if (!password) {
		throw new LDAPAuthenticationError("Invalid LDAP username or password");
	}

	const directory = await bindAsService(provider);
	try {
		const escapedUsername = Filter.escape(username.trim());
		const userFilter = provider.user_filter.replace(
			"{username}",
			escapedUsername,
		);
		const attributes = new Set([
			provider.username_attribute,
			provider.email_attribute,
			provider.display_name_attribute,
		]);
		if (provider.active_directory) attributes.add("userAccountControl");

		let searchEntries: Record<string, unknown>[];
		try {
			const result = await directory.search(provider.user_base_dn, {
				scope: "sub",
				filter: userFilter,
				attributes: [...attributes].sort(),
				sizeLimit: 2,
			});
			searchEntries = result.searchEntries as unknown as Record<
				string,
				unknown
			>[];
		} catch {
			throw new LDAPUnavailableError("LDAP search failed");
		}

		if (searchEntries.length !== 1) {
			throw new LDAPAuthenticationError("Invalid LDAP username or password");
		}

		const entry = searchEntries[0]!;
		if (provider.active_directory) {
			const uac = first(entry, "userAccountControl");
			if (uac && Number(uac) & 2) {
				throw new LDAPAuthenticationError("LDAP account is disabled");
			}
		}

		const email = first(entry, provider.email_attribute);
		const directoryUsername =
			first(entry, provider.username_attribute) || username.trim();
		const fullName =
			first(entry, provider.display_name_attribute) || directoryUsername;
		if (!email || !EMAIL_RE.test(email)) {
			throw new LDAPAuthenticationError(
				"LDAP account has no valid email attribute",
			);
		}

		const entryDn = String(entry.dn);
		const userClient = makeClient(provider);
		try {
			if (provider.encryption === "start_tls") {
				await userClient.startTLS(
					provider.verify_cert ? undefined : { rejectUnauthorized: false },
				);
			}
			await userClient.bind(entryDn, password);
		} catch {
			throw new LDAPAuthenticationError("Invalid LDAP username or password");
		} finally {
			await userClient.unbind().catch(() => {});
		}

		return { dn: entryDn, username: directoryUsername, email, fullName };
	} finally {
		await directory.unbind().catch(() => {});
	}
}
