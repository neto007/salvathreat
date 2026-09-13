/**
 * Port of `backend/app/routers/diagrams.py`.
 *
 * Same documented quirk as `products.ts` (see docs/bun-migration-findings.md
 * #2): `list_diagrams` gates the admin bypass on `current_user.role`, not
 * `effective_role`, unlike `can_access_product`/`can_edit_product` used by
 * every other endpoint here. Ported as-is.
 */
import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { canAccessProduct, canEditProduct, PermissionDenied, requireStandardOrAdmin } from "../auth/permissions";
import type { ProductForAccessCheck } from "../auth/permissions";
import { settings } from "../config";
import { prisma } from "../database";
import { HttpError } from "../errors";
import { logEvent } from "../services/audit";
import { createVersion } from "../services/version";
import { DiagramCreateSchema, DiagramUpdateSchema, serializeDiagram } from "../schemas/diagram";
import type { DiagramRow } from "../schemas/diagram";
import { parseJsonBody, parseJsonBodyWithRaw } from "../validate";
import type { AppEnv } from "../hono-env";

export const diagramsRouter = new Hono<AppEnv>();
diagramsRouter.use("*", requireAuth);

const withProductCollaborators = { include: { products: { include: { product_collaborators: true } } } } as const;

function toProductCheck(product: { user_id: number; is_public: boolean; product_collaborators: { user_id: number; role: string }[] }): ProductForAccessCheck {
  return product;
}

function response(diagram: DiagramRow, product: ProductForAccessCheck, user: ReturnType<typeof getCurrentUser>) {
  return serializeDiagram(diagram, canEditProduct(user, product));
}

diagramsRouter.get("/", async (c) => {
  const user = getCurrentUser(c);
  const productIdParam = c.req.query("product_id");
  const skip = Number(c.req.query("skip") ?? "0");
  const limit = Number(c.req.query("limit") ?? "100");

  // NOTE: `role`, not `effectiveRole` — see file-level comment.
  const scopeWhere =
    user.role === "admin"
      ? {}
      : {
          products: {
            OR: [{ user_id: user.id }, { product_collaborators: { some: { user_id: user.id } } }, { is_public: true }],
          },
        };

  let productIdFilter: number | undefined;
  if (productIdParam) {
    const productId = Number(productIdParam);
    const product = await prisma.products.findUnique({ where: { id: productId }, include: { product_collaborators: true } });
    if (!product) {
      throw new HttpError(404, "Product not found");
    }
    if (!canAccessProduct(user, toProductCheck(product))) {
      throw new PermissionDenied("Not authorized to access this product");
    }
    productIdFilter = productId;
  }

  const diagrams = await prisma.diagrams.findMany({
    where: { ...scopeWhere, ...(productIdFilter !== undefined ? { product_id: productIdFilter } : {}) },
    skip,
    take: limit,
    include: { products: { include: { product_collaborators: true } } },
  });
  return c.json(diagrams.map((d) => response(d, toProductCheck(d.products), user)));
});

diagramsRouter.get("/:diagramId", async (c) => {
  const diagramId = Number(c.req.param("diagramId"));
  const user = getCurrentUser(c);

  const diagram = await prisma.diagrams.findUnique({ where: { id: diagramId }, ...withProductCollaborators });
  if (!diagram) {
    throw new HttpError(404, `Diagram with id ${diagramId} not found`);
  }
  const product = toProductCheck(diagram.products);
  if (!canAccessProduct(user, product)) {
    throw new PermissionDenied("Not authorized to access this diagram");
  }
  return c.json(response(diagram, product, user));
});

const SEVERITY_RANK = ["low", "medium", "high", "critical"];

/**
 * Threat-count + worst-severity summary for a single diagram — used to
 * render a badge on a node that links to this diagram as a collapsed
 * sub-system (see DiagramRightPanel's "linked diagram" picker), without the
 * caller having to fetch and reduce every individual diagram_threats row
 * itself. Counts every threat regardless of status (identified/mitigated/
 * accepted) — this is inherent risk found, not residual/mitigation-adjusted
 * risk; see `routers/analytics.ts` for that separate calculation.
 */
diagramsRouter.get("/:diagramId/threat-summary", async (c) => {
  const diagramId = Number(c.req.param("diagramId"));
  const user = getCurrentUser(c);

  const diagram = await prisma.diagrams.findUnique({ where: { id: diagramId }, ...withProductCollaborators });
  if (!diagram) {
    throw new HttpError(404, `Diagram with id ${diagramId} not found`);
  }
  if (!canAccessProduct(user, toProductCheck(diagram.products))) {
    throw new PermissionDenied("Not authorized to access this diagram");
  }

  const threats = await prisma.diagram_threats.findMany({
    where: { diagram_id: diagramId },
    select: { severity: true },
  });
  const highestSeverity = threats.reduce<string | null>((worst, t) => {
    if (!t.severity) return worst;
    if (!worst || SEVERITY_RANK.indexOf(t.severity) > SEVERITY_RANK.indexOf(worst)) return t.severity;
    return worst;
  }, null);

  return c.json({ threat_count: threats.length, highest_severity: highestSeverity });
});

/**
 * Generic vulnerability-management findings export — a vendor-neutral
 * `{name, type, findings: [...]}` JSON shape (title/description/severity/
 * mitigation/status per finding) that's importable by ASPM/vulnerability
 * management platforms accepting a generic findings feed. One finding per
 * (element, threat) pair; linked mitigations are folded into that finding's
 * `mitigation` field rather than becoming separate findings. `unique_id_from_tool`
 * is stable across re-exports of the same diagram_threats row, so re-importing
 * the same diagram with deduplication-on-update enabled updates the existing
 * finding instead of creating a duplicate.
 */
const FINDING_SEVERITY: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

diagramsRouter.get("/:diagramId/export-threat", async (c) => {
  const diagramId = Number(c.req.param("diagramId"));
  const user = getCurrentUser(c);
  const modelIdParam = c.req.query("model_id");
  const lang = c.req.query("lang") === "pt" ? "pt" : "en";

  const diagram = await prisma.diagrams.findUnique({ where: { id: diagramId }, ...withProductCollaborators });
  if (!diagram) {
    throw new HttpError(404, `Diagram with id ${diagramId} not found`);
  }
  if (!canAccessProduct(user, toProductCheck(diagram.products))) {
    throw new PermissionDenied("Not authorized to access this diagram");
  }

  const nodeLabels = new Map<string, string>();
  const diagramData = (diagram.diagram_data ?? {}) as { nodes?: { id?: string; data?: { label?: string } }[] };
  for (const n of diagramData.nodes ?? []) {
    if (n.id) nodeLabels.set(n.id, n.data?.label ?? n.id);
  }

  const threatWhere: Record<string, unknown> = { diagram_id: diagramId };
  if (modelIdParam !== undefined) threatWhere.model_id = Number(modelIdParam);

  const diagramThreats = await prisma.diagram_threats.findMany({
    where: threatWhere,
    include: { threats: true, diagram_mitigations: { include: { mitigations: true } } },
    orderBy: { id: "asc" },
  });

  const findings = diagramThreats.map((dt) => {
    const name = (lang === "pt" && dt.threats.name_pt) || dt.threats.name;
    const description = (lang === "pt" && dt.threats.description_pt) || dt.threats.description || "";
    const elementLabel = nodeLabels.get(dt.element_id) ?? dt.element_id;

    const mitigationText = dt.diagram_mitigations
      .map((dm) => {
        const mName = (lang === "pt" && dm.mitigations.name_pt) || dm.mitigations.name;
        const mDesc = (lang === "pt" && dm.mitigations.description_pt) || dm.mitigations.description;
        return mDesc ? `${mName}: ${mDesc}` : mName;
      })
      .join("\n");

    return {
      title: `${name} — ${elementLabel}`,
      description,
      severity: FINDING_SEVERITY[dt.severity ?? ""] ?? "Info",
      mitigation: mitigationText || undefined,
      component_name: elementLabel,
      date: dt.created_at.toISOString().slice(0, 10),
      active: dt.status !== "mitigated" && dt.status !== "accepted",
      is_mitigated: dt.status === "mitigated",
      risk_accepted: dt.status === "accepted",
      // Approved in SalvaThreat by a human via the AI-proposal review flow —
      // not the same guarantee as a pentester manually confirming exploitability,
      // but distinct from an unreviewed automated-scanner hit.
      verified: true,
      static_finding: false,
      dynamic_finding: false,
      unique_id_from_tool: `salvathreat-diagram-${diagramId}-threat-${dt.id}`,
      vuln_id_from_tool: `threat-${dt.threat_id}`,
      references: `${settings.frontendUrl}/diagrams?diagram=${diagramId}`,
      tags: [dt.element_type, dt.threats.category].filter((v): v is string => !!v),
    };
  });

  return c.json({
    name: `${diagram.name} — SalvaThreat Threat Model`,
    type: "SalvaThreat Threat Model",
    description: `Exported from SalvaThreat diagram #${diagramId} ("${diagram.name}") on ${new Date().toISOString().slice(0, 10)}.`,
    findings,
  });
});

diagramsRouter.post("/", async (c) => {
  const user = getCurrentUser(c);
  requireStandardOrAdmin(user);
  const body = await parseJsonBody(c, DiagramCreateSchema);

  const product = await prisma.products.findUnique({ where: { id: body.product_id }, include: { product_collaborators: true } });
  if (!product) {
    throw new HttpError(404, `Product with id ${body.product_id} not found`);
  }
  if (!canEditProduct(user, toProductCheck(product))) {
    throw new PermissionDenied("Not authorized to create diagrams for this product");
  }

  const diagram = await prisma.diagrams.create({
    data: {
      name: body.name,
      description: body.description,
      diagram_data: (body.diagram_data ?? undefined) as Prisma.InputJsonValue | undefined,
      product_id: body.product_id,
      created_by: user.id,
    },
  });

  await logEvent("diagram_created", {
    entityType: "diagram",
    entityName: diagram.name,
    details: { diagram_id: diagram.id },
    productId: diagram.product_id,
    diagramId: diagram.id,
    userId: user.id,
  });

  return c.json(response(diagram, toProductCheck(product), user), 201);
});

diagramsRouter.put("/:diagramId", async (c) => {
  const diagramId = Number(c.req.param("diagramId"));
  const user = getCurrentUser(c);
  const { data: body, raw } = await parseJsonBodyWithRaw(c, DiagramUpdateSchema);

  const existing = await prisma.diagrams.findUnique({ where: { id: diagramId }, ...withProductCollaborators });
  if (!existing) {
    throw new HttpError(404, `Diagram with id ${diagramId} not found`);
  }
  if (!canEditProduct(user, toProductCheck(existing.products))) {
    throw new PermissionDenied("Not authorized to modify this diagram");
  }

  // `exclude_unset` equivalent: only keys actually present in the raw body apply.
  const rawKeys = raw && typeof raw === "object" ? Object.keys(raw as Record<string, unknown>) : [];
  const updateData: Record<string, unknown> = {};
  for (const key of rawKeys) {
    if (key in body) updateData[key] = (body as Record<string, unknown>)[key];
  }

  // Extract version-related fields (not columns on `diagrams` directly, except auto_version).
  const versionComment = updateData.version_comment as string | null | undefined;
  const autoVersion = updateData.auto_version as boolean | null | undefined;
  delete updateData.version_comment;
  delete updateData.auto_version;

  const data: Record<string, unknown> = { ...updateData };
  if (autoVersion !== null && autoVersion !== undefined) {
    data.auto_version = autoVersion;
  }

  if ("product_id" in updateData && updateData.product_id !== null && updateData.product_id !== undefined) {
    const newProductId = updateData.product_id as number;
    const newProduct = await prisma.products.findUnique({ where: { id: newProductId }, include: { product_collaborators: true } });
    if (!newProduct) {
      throw new HttpError(404, `Product with id ${newProductId} not found`);
    }
    if (!canEditProduct(user, toProductCheck(newProduct))) {
      throw new PermissionDenied("Not authorized to move diagram to this product");
    }
  }

  const effectiveAutoVersion = autoVersion ?? existing.auto_version;
  const shouldVersion = effectiveAutoVersion || versionComment !== undefined;

  if (shouldVersion) {
    try {
      await createVersion(existing.id, versionComment ?? null, user.id);
    } catch (e) {
      // Log error but don't fail the update — same as the Python `except Exception`.
      c.get("logger")?.error({ err: e }, "Failed to create version");
    }
  }

  const updated = await prisma.diagrams.update({ where: { id: diagramId }, data });

  await logEvent("diagram_saved", {
    entityType: "diagram",
    entityName: updated.name,
    details: { diagram_id: updated.id },
    productId: updated.product_id,
    diagramId: updated.id,
    userId: user.id,
  });

  const product = "product_id" in updateData ? await prisma.products.findUnique({ where: { id: updated.product_id }, include: { product_collaborators: true } }) : existing.products;
  return c.json(response(updated, toProductCheck(product!), user));
});

diagramsRouter.delete("/:diagramId", async (c) => {
  const diagramId = Number(c.req.param("diagramId"));
  const user = getCurrentUser(c);

  const existing = await prisma.diagrams.findUnique({ where: { id: diagramId }, ...withProductCollaborators });
  if (!existing) {
    throw new HttpError(404, `Diagram with id ${diagramId} not found`);
  }
  if (!canEditProduct(user, toProductCheck(existing.products))) {
    throw new PermissionDenied("Not authorized to delete this diagram");
  }

  await prisma.diagrams.delete({ where: { id: diagramId } });
  return c.body(null, 204);
});
