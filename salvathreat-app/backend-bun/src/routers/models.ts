/**
 * Port of `backend/app/routers/models.py`.
 *
 * Note the Python file itself only depends on `get_current_user` (auth) —
 * NOT `require_standard_or_admin` or any ownership check, on ANY of its
 * endpoints, including `create`/`update`/`delete`. `list_all_models`'s
 * docstring even says "for admin purposes" but the code enforces nothing of
 * the kind. Ported as-is; logged in docs/bun-migration-findings.md.
 */
import { Hono } from "hono";
import { getCurrentUser, requireAuth } from "../auth/dependencies";
import { prisma } from "../database";
import { HttpError } from "../errors";
import type { AppEnv } from "../hono-env";
import type { ModelRow } from "../schemas/model";
import {
	ModelCreateSchema,
	ModelUpdateSchema,
	serializeModelWithFramework,
} from "../schemas/model";
import { parseIntPathParam } from "../utils/fastapi-params";
import { parseJsonBody } from "../validate";

export const modelsRouter = new Hono<AppEnv>();
modelsRouter.use("*", requireAuth);

async function countsFor(modelId: number) {
	const [threatCount, mitigationCount] = await Promise.all([
		prisma.diagram_threats.count({ where: { model_id: modelId } }),
		prisma.diagram_mitigations.count({ where: { model_id: modelId } }),
	]);
	return { threatCount, mitigationCount };
}

modelsRouter.post("/", async (c) => {
	const user = getCurrentUser(c);
	const body = await parseJsonBody(c, ModelCreateSchema);

	// Verify diagram exists.
	const diagram = await prisma.diagrams.findUnique({
		where: { id: body.diagram_id },
	});
	if (!diagram) {
		throw new HttpError(404, "Diagram not found");
	}

	// Verify framework exists.
	const framework = await prisma.frameworks.findUnique({
		where: { id: body.framework_id },
	});
	if (!framework) {
		throw new HttpError(404, "Framework not found");
	}

	// Check if model already exists for this diagram/framework combination.
	const existingModel = await prisma.models.findFirst({
		where: { diagram_id: body.diagram_id, framework_id: body.framework_id },
	});
	if (existingModel) {
		throw new HttpError(
			400,
			`A ${framework.name} model already exists for this diagram`,
		);
	}

	const newModel = await prisma.models.create({
		data: {
			diagram_id: body.diagram_id,
			framework_id: body.framework_id,
			name: body.name,
			description: body.description,
			status: "in_progress",
			created_by: user.id,
		},
	});

	return c.json(
		serializeModelWithFramework(newModel as ModelRow, framework.name, 0, 0),
		201,
	);
});

modelsRouter.get("/:modelId", async (c) => {
	const modelId = parseIntPathParam("model_id", c.req.param("modelId"));

	const model = await prisma.models.findUnique({ where: { id: modelId } });
	if (!model) {
		throw new HttpError(404, "Model not found");
	}

	const framework = await prisma.frameworks.findUnique({
		where: { id: model.framework_id },
	});
	const { threatCount, mitigationCount } = await countsFor(modelId);

	return c.json(
		serializeModelWithFramework(
			model as ModelRow,
			framework?.name ?? "Unknown",
			threatCount,
			mitigationCount,
		),
	);
});

modelsRouter.get("/diagram/:diagramId", async (c) => {
	const diagramId = parseIntPathParam("diagram_id", c.req.param("diagramId"));

	// Verify diagram exists.
	const diagram = await prisma.diagrams.findUnique({
		where: { id: diagramId },
	});
	if (!diagram) {
		throw new HttpError(404, "Diagram not found");
	}

	const models = await prisma.models.findMany({
		where: { diagram_id: diagramId },
	});

	const result = [];
	for (const model of models) {
		const framework = await prisma.frameworks.findUnique({
			where: { id: model.framework_id },
		});
		const { threatCount, mitigationCount } = await countsFor(model.id);
		result.push(
			serializeModelWithFramework(
				model as ModelRow,
				framework?.name ?? "Unknown",
				threatCount,
				mitigationCount,
			),
		);
	}

	return c.json(result);
});

modelsRouter.put("/:modelId", async (c) => {
	const modelId = parseIntPathParam("model_id", c.req.param("modelId"));
	const body = await parseJsonBody(c, ModelUpdateSchema);

	const model = await prisma.models.findUnique({ where: { id: modelId } });
	if (!model) {
		throw new HttpError(404, "Model not found");
	}

	// Update fields if provided. No `exclude_unset` in the Python source —
	// it checks `is not None` per field, so an explicit `null` is the same
	// as omitting the key.
	const data: Record<string, unknown> = {};
	if (body.name !== null) data.name = body.name;
	if (body.description !== null) data.description = body.description;
	if (body.status !== null) {
		data.status = body.status;
		// Auto-set completed_at when status changes to completed.
		if (body.status === "completed" && !model.completed_at) {
			data.completed_at = new Date();
		}
	}
	// Explicit completed_at always wins over the auto-set above (applied after).
	if (body.completed_at !== null) {
		data.completed_at = body.completed_at;
	}

	const updated = await prisma.models.update({
		where: { id: modelId },
		data,
	});

	const framework = await prisma.frameworks.findUnique({
		where: { id: updated.framework_id },
	});
	const { threatCount, mitigationCount } = await countsFor(modelId);

	return c.json(
		serializeModelWithFramework(
			updated as ModelRow,
			framework?.name ?? "Unknown",
			threatCount,
			mitigationCount,
		),
	);
});

modelsRouter.delete("/:modelId", async (c) => {
	const modelId = parseIntPathParam("model_id", c.req.param("modelId"));

	const model = await prisma.models.findUnique({ where: { id: modelId } });
	if (!model) {
		throw new HttpError(404, "Model not found");
	}

	// Cascading delete: `diagram_threats.model_id` / `diagram_mitigations.model_id`
	// are `onDelete: Cascade` at the DB level (schema.prisma), same effect as
	// the Python ORM's `cascade="all, delete-orphan"` on `Model.diagram_threats`
	// / `.diagram_mitigations` — no manual cleanup needed here.
	await prisma.models.delete({ where: { id: modelId } });

	return c.body(null, 204);
});

modelsRouter.get("/", async (c) => {
	const models = await prisma.models.findMany();

	const result = [];
	for (const model of models) {
		const framework = await prisma.frameworks.findUnique({
			where: { id: model.framework_id },
		});
		const { threatCount, mitigationCount } = await countsFor(model.id);
		result.push(
			serializeModelWithFramework(
				model as ModelRow,
				framework?.name ?? "Unknown",
				threatCount,
				mitigationCount,
			),
		);
	}

	return c.json(result);
});
