/**
 * Port of `backend/app/routers/oidc_providers.py` — admin CRUD for OIDC
 * identity-provider configurations. Admin-only (`require_admin`, i.e.
 * `effective_role === "admin"` — verified against the Python source, not
 * assumed).
 *
 * Scope note: this router is ONLY the admin-facing config CRUD. The actual
 * OIDC authorization-code/callback login flow lives in `src/routers/auth.ts`
 * (`/api/auth/oidc/*`), ported from `routers/auth.py`'s `/oidc/*` endpoints.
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
	applyOidcCreateValidators,
	applyOidcUpdateValidators,
	OIDCProviderCreateSchema,
	OIDCProviderUpdateSchema,
	serializeOidcProvider,
} from "../schemas/oidc-provider";
import {
	parsePydanticJsonBody,
	parsePydanticJsonBodyWithRaw,
} from "../schemas/pydantic-detail";

export const oidcProvidersRouter = new Hono<AppEnv>();
oidcProvidersRouter.use("*", requireAuth);

oidcProvidersRouter.get("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const providers = await prisma.oidc_providers.findMany({
		orderBy: { id: "asc" },
	});
	return c.json(providers.map(serializeOidcProvider));
});

oidcProvidersRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const body = applyOidcCreateValidators(
		await parsePydanticJsonBody(c, OIDCProviderCreateSchema),
	);

	let provider: Awaited<ReturnType<typeof prisma.oidc_providers.create>>;
	try {
		provider = await prisma.oidc_providers.create({
			data: {
				name: body.name,
				display_name: body.display_name,
				issuer: body.issuer,
				metadata_url: body.metadata_url,
				client_id: body.client_id,
				client_secret_encrypted: encryptSecret(body.client_secret),
				scopes: body.scopes,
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
				`OIDC provider with name '${body.name}' already exists`,
			);
		}
		throw err;
	}
	return c.json(serializeOidcProvider(provider), 201);
});

oidcProvidersRouter.put("/:providerId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const providerId = Number(c.req.param("providerId"));

	const existing = await prisma.oidc_providers.findUnique({
		where: { id: providerId },
	});
	if (!existing) {
		throw new HttpError(404, "OIDC provider not found");
	}

	const { data: body, raw } = await parsePydanticJsonBodyWithRaw(
		c,
		OIDCProviderUpdateSchema,
	);
	applyOidcUpdateValidators(body as Record<string, unknown>);

	// `exclude_unset` equivalent: only fields present in the raw JSON body are applied.
	const rawKeys =
		raw && typeof raw === "object"
			? Object.keys(raw as Record<string, unknown>)
			: [];
	const data: Record<string, unknown> = {};
	for (const key of rawKeys) {
		if (!(key in body)) continue;
		if (key === "client_secret") {
			const newSecret = (body as Record<string, unknown>).client_secret as
				| string
				| null
				| undefined;
			if (newSecret) {
				data.client_secret_encrypted = encryptSecret(newSecret);
			}
			continue;
		}
		data[key] = (body as Record<string, unknown>)[key];
	}

	const updated = await prisma.oidc_providers.update({
		where: { id: providerId },
		data,
	});
	return c.json(serializeOidcProvider(updated));
});

oidcProvidersRouter.delete("/:providerId", async (c) => {
	const user = getCurrentUser(c);
	requireAdmin(user);
	const providerId = Number(c.req.param("providerId"));

	const existing = await prisma.oidc_providers.findUnique({
		where: { id: providerId },
	});
	if (!existing) {
		throw new HttpError(404, "OIDC provider not found");
	}

	await prisma.oidc_providers.delete({ where: { id: providerId } });
	return c.body(null, 204);
});
