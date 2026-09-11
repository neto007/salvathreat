/**
 * Port of `backend/app/routers/ldap_providers.py` — admin CRUD and
 * connection checks for LDAP identity providers. Admin-only
 * (`require_admin`, i.e. `effective_role === "admin"` — verified against
 * the Python source, not assumed).
 *
 * Scope note: this router is ONLY the admin-facing config CRUD. The actual
 * LDAP bind-and-authenticate login flow (`app/services/ldap_auth.py`,
 * `routers/auth.py`'s LDAP-login endpoints) is out of scope and owned by the
 * coordinating session. `POST /:providerId/test` IS ported for real — it
 * calls `services/ldap.ts::testLdapConnection` (the coordinating session's
 * `ldapts`-based port of `services/ldap_auth.py::test_ldap_connection`,
 * which landed in this repo while this router was being written), same as
 * Python calling the sibling function from the same excluded service.
 */
import { Prisma } from "@prisma/client";
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { requireAdmin } from "../auth/permissions";
import { encryptSecret } from "../auth/secrets";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
	applyLdapCreateValidators,
	applyLdapUpdateValidators,
	LDAPProviderCreateSchema,
	LDAPProviderUpdateSchema,
	serializeLdapConnectionTest,
	serializeLdapProvider,
} from "../schemas/ldap-provider";
import {
	parsePydanticJsonBody,
	parsePydanticJsonBodyWithRaw,
} from "../schemas/pydantic-detail";
import { LDAPUnavailableError, testLdapConnection } from "../services/ldap";

export const ldapProvidersRouter = new Hono<AppEnv>();
ldapProvidersRouter.use("*", requireAuth);

ldapProvidersRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const providers = await prisma.ldap_providers.findMany({
		orderBy: { id: "asc" },
	});
	return c.json(providers.map(serializeLdapProvider));
});

ldapProvidersRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const body = applyLdapCreateValidators(
		await parsePydanticJsonBody(c, LDAPProviderCreateSchema),
	);

	let provider: Awaited<ReturnType<typeof prisma.ldap_providers.create>>;
	try {
		provider = await prisma.ldap_providers.create({
			data: {
				name: body.name,
				display_name: body.display_name,
				host: body.host,
				port: body.port,
				encryption: body.encryption,
				verify_cert: body.verify_cert,
				bind_dn: body.bind_dn,
				bind_password_encrypted: encryptSecret(body.bind_password),
				user_base_dn: body.user_base_dn,
				user_filter: body.user_filter,
				username_attribute: body.username_attribute,
				email_attribute: body.email_attribute,
				display_name_attribute: body.display_name_attribute,
				active_directory: body.active_directory,
				auto_create_users: body.auto_create_users,
				is_enabled: body.is_enabled,
			},
		});
	} catch (err) {
		if (
			err instanceof Prisma.PrismaClientKnownRequestError &&
			err.code === "P2002"
		) {
			throw new HttpError(
				409,
				`LDAP provider with name '${body.name}' already exists`,
			);
		}
		throw err;
	}
	return c.json(serializeLdapProvider(provider), 201);
});

ldapProvidersRouter.put("/:providerId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const providerId = Number(c.req.param("providerId"));

	const existing = await prisma.ldap_providers.findUnique({
		where: { id: providerId },
	});
	if (!existing) {
		throw new HttpError(404, "LDAP provider not found");
	}

	const { data: body, raw } = await parsePydanticJsonBodyWithRaw(
		c,
		LDAPProviderUpdateSchema,
	);
	applyLdapUpdateValidators(body as Record<string, unknown>);

	// `exclude_unset` equivalent: only fields present in the raw JSON body are applied.
	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];
	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (!(key in body)) continue;
		if (key === "bind_password") {
			const newPassword = (body as Record<string, unknown>).bind_password as
				| string
				| null
				| undefined;
			if (newPassword) {
				data.bind_password_encrypted = encryptSecret(newPassword);
			}
			continue;
		}
		data[key] = (body as Record<string, unknown>)[key];
	}

	const updated = await prisma.ldap_providers.update({
		where: { id: providerId },
		data,
	});
	return c.json(serializeLdapProvider(updated));
});

ldapProvidersRouter.post("/:providerId/test", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const providerId = Number(c.req.param("providerId"));

	const existing = await prisma.ldap_providers.findUnique({
		where: { id: providerId },
	});
	if (!existing) {
		throw new HttpError(404, "LDAP provider not found");
	}

	try {
		await testLdapConnection(existing);
	} catch (err) {
		if (err instanceof LDAPUnavailableError) {
			throw new HttpError(400, err.message);
		}
		throw err;
	}
	return c.json(
		serializeLdapConnectionTest(
			true,
			"LDAP bind and user base query succeeded",
		),
	);
});

ldapProvidersRouter.delete("/:providerId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const providerId = Number(c.req.param("providerId"));

	const existing = await prisma.ldap_providers.findUnique({
		where: { id: providerId },
	});
	if (!existing) {
		throw new HttpError(404, "LDAP provider not found");
	}

	const linkedUsers = await prisma.users.count({
		where: { ldap_provider: existing.name },
	});
	if (linkedUsers > 0) {
		throw new HttpError(
			409,
			`LDAP provider has ${linkedUsers} linked user(s); disable it instead of deleting it`,
		);
	}

	await prisma.ldap_providers.delete({ where: { id: providerId } });
	return c.body(null, 204);
});
