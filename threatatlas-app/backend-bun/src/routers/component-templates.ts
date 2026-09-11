/** Port of `backend/app/routers/component_templates.py`. */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { canEditProduct, PermissionDenied, requireAdmin, requireStandardOrAdmin } from "../auth/permissions";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import {
  ApplyTemplateRequestSchema,
  ComponentTemplateCreateSchema,
  ComponentTemplateUpdateSchema,
  KBLinkPayloadSchema,
  serializeDetail,
  serializeListItem,
} from "../schemas/component-template";
import type { ComponentTemplateRow, KBMitigationItem, KBThreatItem } from "../schemas/component-template";
import { logEvent } from "../services/audit";
import { parseJsonBody } from "../validate";

export const componentTemplatesRouter = new Hono<AppEnv>();
componentTemplatesRouter.use("*", requireAuth);

async function getKbThreats(componentId: number, frameworkId: number | null, locale?: string): Promise<KBThreatItem[]> {
  const rows = await prisma.component_template_threats.findMany({
    where: { component_id: componentId, ...(frameworkId ? { threats: { framework_id: frameworkId } } : {}) },
    include: { threats: { include: { frameworks: { select: { name: true } } } } },
  });
  return rows
    .map((r) => {
      const usePt = locale === "pt" && r.threats.name_pt != null;
      return {
        id: r.threats.id,
        name: usePt ? (r.threats.name_pt as string) : r.threats.name,
        description: usePt ? (r.threats.description_pt ?? null) : r.threats.description,
        category: r.threats.category,
        framework_id: r.threats.framework_id,
        framework_name: r.threats.frameworks.name,
      };
    })
    .sort((a, b) => (a.category ?? "").localeCompare(b.category ?? "") || a.name.localeCompare(b.name));
}

async function getKbMitigations(componentId: number, frameworkId: number | null, locale?: string): Promise<KBMitigationItem[]> {
  const rows = await prisma.component_template_mitigations.findMany({
    where: { component_id: componentId, ...(frameworkId ? { mitigations: { framework_id: frameworkId } } : {}) },
    include: { mitigations: { include: { frameworks: { select: { name: true } } } } },
  });
  return rows
    .map((r) => {
      const usePt = locale === "pt" && r.mitigations.name_pt != null;
      return {
        id: r.mitigations.id,
        name: usePt ? (r.mitigations.name_pt as string) : r.mitigations.name,
        description: usePt ? (r.mitigations.description_pt ?? null) : r.mitigations.description,
        category: r.mitigations.category,
        framework_id: r.mitigations.framework_id,
        framework_name: r.mitigations.frameworks.name,
      };
    })
    .sort((a, b) => (a.category ?? "").localeCompare(b.category ?? "") || a.name.localeCompare(b.name));
}

// ── KB browse endpoints registered before "/:templateId" — segment count
// differs (two segments vs one) so there is no real routing ambiguity in
// Hono either way, same as in the FastAPI source. Kept in the same relative
// order as the Python file for easy side-by-side diffing.

componentTemplatesRouter.get("/", async (c) => {
  const user = getCurrentUser(c);
  const frameworkId = c.req.query("framework_id") ? Number(c.req.query("framework_id")) : null;

  const rows = await prisma.component_templates.findMany({ orderBy: [{ category: "asc" }, { name: "asc" }] });

  const countRows = await prisma.component_template_threats.findMany({
    where: frameworkId ? { threats: { framework_id: frameworkId } } : {},
    select: { component_id: true },
  });
  const kbCounts = new Map<number, number>();
  for (const r of countRows) kbCounts.set(r.component_id, (kbCounts.get(r.component_id) ?? 0) + 1);

  const grouped = new Map<string, ReturnType<typeof serializeListItem>[]>();
  for (const ct of rows as ComponentTemplateRow[]) {
    const count = kbCounts.has(ct.id) ? kbCounts.get(ct.id)! : undefined;
    const list = grouped.get(ct.category) ?? [];
    list.push(serializeListItem(ct, count ?? null, user.locale));
    grouped.set(ct.category, list);
  }

  const result = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([category, components]) => ({ category, components }));
  return c.json(result);
});

componentTemplatesRouter.get("/kb/frameworks", async (c) => {
  const frameworks = await prisma.frameworks.findMany({ orderBy: { name: "asc" } });
  const counts = await prisma.threats.groupBy({ by: ["framework_id"], _count: { id: true } });
  const countMap = new Map(counts.map((r) => [r.framework_id, r._count.id]));
  return c.json(frameworks.map((f) => ({ id: f.id, name: f.name, threat_count: countMap.get(f.id) ?? 0 })));
});

componentTemplatesRouter.get("/kb/threats", async (c) => {
  const user = getCurrentUser(c);
  const frameworkId = Number(c.req.query("framework_id"));
  const q = c.req.query("q") ?? "";
  const threats = await prisma.threats.findMany({
    where: { framework_id: frameworkId, ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) },
    orderBy: [{ category: "asc" }, { name: "asc" }],
  });
  return c.json(
    threats.map((t) => {
      const usePt = user.locale === "pt" && t.name_pt != null;
      return {
        id: t.id,
        name: usePt ? t.name_pt! : t.name,
        category: t.category,
        description: usePt ? (t.description_pt ?? null) : t.description,
      };
    }),
  );
});

componentTemplatesRouter.get("/kb/mitigations", async (c) => {
  const user = getCurrentUser(c);
  const frameworkId = Number(c.req.query("framework_id"));
  const q = c.req.query("q") ?? "";
  const mits = await prisma.mitigations.findMany({
    where: { framework_id: frameworkId, ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) },
    orderBy: [{ category: "asc" }, { name: "asc" }],
  });
  return c.json(
    mits.map((m) => {
      const usePt = user.locale === "pt" && m.name_pt != null;
      return {
        id: m.id,
        name: usePt ? m.name_pt! : m.name,
        category: m.category,
        description: usePt ? (m.description_pt ?? null) : m.description,
      };
    }),
  );
});

componentTemplatesRouter.get("/:templateId", async (c) => {
  const user = getCurrentUser(c);
  const templateId = Number(c.req.param("templateId"));
  const frameworkId = c.req.query("framework_id") ? Number(c.req.query("framework_id")) : null;

  const ct = await prisma.component_templates.findUnique({ where: { id: templateId } });
  if (!ct) {
    throw new HttpError(404, "Component template not found");
  }

  const [kbThreats, kbMits] = await Promise.all([
    getKbThreats(templateId, frameworkId, user.locale),
    getKbMitigations(templateId, frameworkId, user.locale),
  ]);
  return c.json(
    serializeDetail(
      ct as ComponentTemplateRow,
      kbThreats,
      kbMits,
      Array.isArray(ct.threats) ? ct.threats : [],
      Array.isArray(ct.mitigations) ? ct.mitigations : [],
      user.locale,
    ),
  );
});

componentTemplatesRouter.post("/", async (c) => {
  const user = getCurrentUser(c);
  requireAdmin(user);
  const body = await parseJsonBody(c, ComponentTemplateCreateSchema);

  const existing = await prisma.component_templates.findUnique({ where: { slug: body.slug } });
  if (existing) {
    throw new HttpError(409, `Slug '${body.slug}' is already in use`);
  }

  const ct = await prisma.$transaction(async (tx) => {
    const created = await tx.component_templates.create({
      data: {
        name: body.name,
        slug: body.slug,
        category: body.category,
        node_type: body.node_type,
        icon: body.icon,
        description: body.description,
        threats: [],
        mitigations: [],
        is_custom: true,
        created_by: user.id,
      },
    });
    for (const tid of new Set(body.threat_ids)) {
      await tx.component_template_threats.create({ data: { component_id: created.id, threat_id: tid } });
    }
    for (const mid of new Set(body.mitigation_ids)) {
      await tx.component_template_mitigations.create({ data: { component_id: created.id, mitigation_id: mid } });
    }
    return created;
  });

  const [kbThreats, kbMits] = await Promise.all([
    getKbThreats(ct.id, null, user.locale),
    getKbMitigations(ct.id, null, user.locale),
  ]);
  return c.json(serializeDetail(ct as ComponentTemplateRow, kbThreats, kbMits, [], [], user.locale), 201);
});

componentTemplatesRouter.put("/:templateId", async (c) => {
  const templateId = Number(c.req.param("templateId"));
  const user = getCurrentUser(c);
  requireAdmin(user);
  const body = await parseJsonBody(c, ComponentTemplateUpdateSchema);

  const ct = await prisma.component_templates.findUnique({ where: { id: templateId } });
  if (!ct) {
    throw new HttpError(404, "Component template not found");
  }

  const data: Record<string, unknown> = {};

  // Snapshot originals on first edit of a predefined (system) template.
  if (!ct.is_custom && !ct.is_modified) {
    const [origThreats, origMits] = await Promise.all([
      prisma.component_template_threats.findMany({ where: { component_id: templateId }, select: { threat_id: true } }),
      prisma.component_template_mitigations.findMany({ where: { component_id: templateId }, select: { mitigation_id: true } }),
    ]);
    data.original_name = ct.name;
    data.original_description = ct.description;
    data.original_category = ct.category;
    data.original_node_type = ct.node_type;
    data.original_icon = ct.icon;
    data.original_threat_ids = origThreats.map((r) => r.threat_id);
    data.original_mitigation_ids = origMits.map((r) => r.mitigation_id);
    // Bun-only addition (catalog i18n): snapshot the pt-BR translation
    // alongside the English original — see the identical note in threats.ts.
    data.original_name_pt = ct.name_pt;
    data.original_description_pt = ct.description_pt;
    data.is_modified = true;
  }

  if (body.name != null) data.name = body.name;
  if (body.slug != null) {
    const conflict = await prisma.component_templates.findFirst({ where: { slug: body.slug, id: { not: templateId } } });
    if (conflict) {
      throw new HttpError(409, `Slug '${body.slug}' is already in use`);
    }
    data.slug = body.slug;
  }
  if (body.category != null) data.category = body.category;
  if (body.node_type != null) data.node_type = body.node_type;
  if (body.icon != null) data.icon = body.icon;
  if (body.description != null) data.description = body.description;

  // Bun-only addition (catalog i18n): editing name/description invalidates
  // the stored Portuguese translation — see the identical note in threats.ts.
  if (body.name != null || body.description != null) {
    data.name_pt = null;
    data.description_pt = null;
  }

  await prisma.$transaction(async (tx) => {
    await tx.component_templates.update({ where: { id: templateId }, data });

    if (body.threat_ids != null) {
      await tx.component_template_threats.deleteMany({ where: { component_id: templateId } });
      for (const tid of new Set(body.threat_ids)) {
        await tx.component_template_threats.create({ data: { component_id: templateId, threat_id: tid } });
      }
    }
    if (body.mitigation_ids != null) {
      await tx.component_template_mitigations.deleteMany({ where: { component_id: templateId } });
      for (const mid of new Set(body.mitigation_ids)) {
        await tx.component_template_mitigations.create({ data: { component_id: templateId, mitigation_id: mid } });
      }
    }
  });

  const updated = await prisma.component_templates.findUniqueOrThrow({ where: { id: templateId } });
  const [kbThreats, kbMits] = await Promise.all([
    getKbThreats(templateId, null, user.locale),
    getKbMitigations(templateId, null, user.locale),
  ]);
  return c.json(
    serializeDetail(
      updated as ComponentTemplateRow,
      kbThreats,
      kbMits,
      Array.isArray(updated.threats) ? updated.threats : [],
      Array.isArray(updated.mitigations) ? updated.mitigations : [],
      user.locale,
    ),
  );
});

componentTemplatesRouter.post("/:templateId/revert", async (c) => {
  const templateId = Number(c.req.param("templateId"));
  const user = getCurrentUser(c);
  requireAdmin(user);

  const ct = await prisma.component_templates.findUnique({ where: { id: templateId } });
  if (!ct) {
    throw new HttpError(404, "Component template not found");
  }
  if (ct.is_custom) {
    throw new HttpError(400, "Custom components cannot be reverted. Delete instead.");
  }
  if (!ct.is_modified) {
    throw new HttpError(400, "This component has not been modified.");
  }
  if (ct.original_name === null) {
    throw new HttpError(400, "Cannot revert: original snapshot is missing.");
  }

  const originalThreatIds = (Array.isArray(ct.original_threat_ids) ? ct.original_threat_ids : []) as number[];
  const originalMitigationIds = (Array.isArray(ct.original_mitigation_ids) ? ct.original_mitigation_ids : []) as number[];

  await prisma.$transaction(async (tx) => {
    await tx.component_templates.update({
      where: { id: templateId },
      data: {
        name: ct.original_name!,
        description: ct.original_description,
        category: ct.original_category!,
        node_type: ct.original_node_type!,
        icon: ct.original_icon,
        // Bun-only addition (catalog i18n): restore the pt-BR translation
        // snapshotted at edit time, alongside the English original.
        name_pt: ct.original_name_pt,
        description_pt: ct.original_description_pt,
        is_modified: false,
        original_name: null,
        original_description: null,
        original_category: null,
        original_node_type: null,
        original_icon: null,
        original_name_pt: null,
        original_description_pt: null,
        original_threat_ids: null as unknown as undefined,
        original_mitigation_ids: null as unknown as undefined,
      },
    });
    await tx.component_template_threats.deleteMany({ where: { component_id: templateId } });
    for (const tid of originalThreatIds) {
      await tx.component_template_threats.create({ data: { component_id: templateId, threat_id: tid } });
    }
    await tx.component_template_mitigations.deleteMany({ where: { component_id: templateId } });
    for (const mid of originalMitigationIds) {
      await tx.component_template_mitigations.create({ data: { component_id: templateId, mitigation_id: mid } });
    }
  });

  const updated = await prisma.component_templates.findUniqueOrThrow({ where: { id: templateId } });
  const [kbThreats, kbMits] = await Promise.all([
    getKbThreats(templateId, null, user.locale),
    getKbMitigations(templateId, null, user.locale),
  ]);
  return c.json(serializeDetail(updated as ComponentTemplateRow, kbThreats, kbMits, [], [], user.locale));
});

componentTemplatesRouter.delete("/:templateId", async (c) => {
  const templateId = Number(c.req.param("templateId"));
  const user = getCurrentUser(c);
  requireAdmin(user);

  const ct = await prisma.component_templates.findUnique({ where: { id: templateId } });
  if (!ct) {
    throw new HttpError(404, "Component template not found");
  }
  if (!ct.is_custom) {
    throw new HttpError(403, "System templates cannot be deleted.");
  }

  await prisma.component_templates.delete({ where: { id: templateId } });
  return c.body(null, 204);
});

componentTemplatesRouter.post("/:templateId/kb-links", async (c) => {
  const templateId = Number(c.req.param("templateId"));
  const user = getCurrentUser(c);
  requireAdmin(user);
  const body = await parseJsonBody(c, KBLinkPayloadSchema);

  const ct = await prisma.component_templates.findUnique({ where: { id: templateId } });
  if (!ct) {
    throw new HttpError(404, "Component template not found");
  }

  const [existingThreats, existingMits] = await Promise.all([
    prisma.component_template_threats.findMany({ where: { component_id: templateId }, select: { threat_id: true } }),
    prisma.component_template_mitigations.findMany({ where: { component_id: templateId }, select: { mitigation_id: true } }),
  ]);
  const existingT = new Set(existingThreats.map((r) => r.threat_id));
  const existingM = new Set(existingMits.map((r) => r.mitigation_id));

  await prisma.$transaction(async (tx) => {
    for (const tid of body.threat_ids) {
      if (!existingT.has(tid)) await tx.component_template_threats.create({ data: { component_id: templateId, threat_id: tid } });
    }
    for (const mid of body.mitigation_ids) {
      if (!existingM.has(mid)) await tx.component_template_mitigations.create({ data: { component_id: templateId, mitigation_id: mid } });
    }
  });

  return c.body(null, 204);
});

componentTemplatesRouter.delete("/:templateId/kb-links/threats/:threatId", async (c) => {
  const user = getCurrentUser(c);
  requireAdmin(user);
  const templateId = Number(c.req.param("templateId"));
  const threatId = Number(c.req.param("threatId"));

  await prisma.component_template_threats.deleteMany({ where: { component_id: templateId, threat_id: threatId } });
  return c.body(null, 204);
});

componentTemplatesRouter.delete("/:templateId/kb-links/mitigations/:mitigationId", async (c) => {
  const user = getCurrentUser(c);
  requireAdmin(user);
  const templateId = Number(c.req.param("templateId"));
  const mitigationId = Number(c.req.param("mitigationId"));

  await prisma.component_template_mitigations.deleteMany({ where: { component_id: templateId, mitigation_id: mitigationId } });
  return c.body(null, 204);
});

componentTemplatesRouter.post("/:templateId/apply", async (c) => {
  const templateId = Number(c.req.param("templateId"));
  const user = getCurrentUser(c);
  requireStandardOrAdmin(user);
  const body = await parseJsonBody(c, ApplyTemplateRequestSchema);

  const template = await prisma.component_templates.findUnique({ where: { id: templateId } });
  if (!template) {
    throw new HttpError(404, "Component template not found");
  }

  const diagram = await prisma.diagrams.findUnique({ where: { id: body.diagram_id }, include: { products: { include: { product_collaborators: true } } } });
  if (!diagram) {
    throw new HttpError(404, "Diagram not found");
  }
  if (!canEditProduct(user, diagram.products)) {
    throw new PermissionDenied("Not authorized to modify this diagram");
  }

  const model = await prisma.models.findUnique({ where: { id: body.model_id } });
  if (!model) {
    throw new HttpError(404, "Model not found");
  }
  if (model.diagram_id !== body.diagram_id) {
    throw new HttpError(400, "Model does not belong to this diagram");
  }

  const [linkedThreatRows, linkedMitRows] = await Promise.all([
    prisma.component_template_threats.findMany({ where: { component_id: templateId }, select: { threat_id: true } }),
    prisma.component_template_mitigations.findMany({ where: { component_id: templateId }, select: { mitigation_id: true } }),
  ]);
  let linkedThreatIds = new Set(linkedThreatRows.map((r) => r.threat_id));
  let linkedMitIds = new Set(linkedMitRows.map((r) => r.mitigation_id));

  if (body.threat_ids != null) {
    const filter = new Set(body.threat_ids);
    linkedThreatIds = new Set([...linkedThreatIds].filter((id) => filter.has(id)));
  }
  if (body.mitigation_ids != null) {
    const filter = new Set(body.mitigation_ids);
    linkedMitIds = new Set([...linkedMitIds].filter((id) => filter.has(id)));
  }

  const applicableThreats =
    linkedThreatIds.size > 0 ? await prisma.threats.findMany({ where: { id: { in: [...linkedThreatIds] }, framework_id: model.framework_id } }) : [];
  const applicableMits =
    linkedMitIds.size > 0 ? await prisma.mitigations.findMany({ where: { id: { in: [...linkedMitIds] }, framework_id: model.framework_id } }) : [];

  let threatsAdded = 0;
  let threatsSkipped = 0;
  let mitigationsAdded = 0;
  let mitigationsSkipped = 0;

  await prisma.$transaction(async (tx) => {
    for (const threat of applicableThreats) {
      const exists = await tx.diagram_threats.findFirst({
        where: { model_id: body.model_id, threat_id: threat.id, element_id: body.element_id },
      });
      if (exists) {
        threatsSkipped += 1;
        continue;
      }
      await tx.diagram_threats.create({
        data: {
          diagram_id: body.diagram_id,
          model_id: body.model_id,
          threat_id: threat.id,
          element_id: body.element_id,
          element_type: body.element_type,
          status: "identified",
        },
      });
      threatsAdded += 1;
    }

    for (const mitigation of applicableMits) {
      const exists = await tx.diagram_mitigations.findFirst({
        where: { model_id: body.model_id, mitigation_id: mitigation.id, element_id: body.element_id, threat_id: null },
      });
      if (exists) {
        mitigationsSkipped += 1;
        continue;
      }
      await tx.diagram_mitigations.create({
        data: {
          diagram_id: body.diagram_id,
          model_id: body.model_id,
          mitigation_id: mitigation.id,
          element_id: body.element_id,
          element_type: body.element_type,
          status: "proposed",
        },
      });
      mitigationsAdded += 1;
    }
  });

  await logEvent("component_template_applied", {
    entityType: "component_template",
    entityName: template.name,
    details: { template_id: templateId, element_id: body.element_id, threats_added: threatsAdded, mitigations_added: mitigationsAdded },
    productId: diagram.product_id,
    diagramId: body.diagram_id,
    userId: user.id,
  });

  return c.json({
    threats_added: threatsAdded,
    mitigations_added: mitigationsAdded,
    threats_skipped: threatsSkipped,
    mitigations_skipped: mitigationsSkipped,
  });
});
