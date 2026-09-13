/**
 * `getDiagramContext` matches an element's free-form `technology` against
 * Component Library template slugs to surface curated threats/mitigations
 * (see ai/tools.ts, ai/system-prompt.ts). Pure DB logic — deterministic,
 * no LLM needed, unlike the chat/tool-calling tests in ai-conversations.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getDiagramContext, type ToolDeps } from "../../src/ai/tools";
import { prisma } from "../../src/database";

let productId: number;
let diagramId: number;

function deps(overrides: Partial<ToolDeps> = {}): ToolDeps {
	return {
		diagramId,
		conversationId: 0,
		modelId: null,
		frameworkId: null,
		proposals: [],
		pendingModelProposalId: null,
		emit: () => {},
		...overrides,
	};
}

beforeAll(async () => {
	const product = await prisma.products.create({
		data: {
			name: "bun-test-component-context-product",
			users: { connect: { id: 1 } },
		},
	});
	productId = product.id;

	const diagram = await prisma.diagrams.create({
		data: {
			name: "bun-test-component-context-diagram",
			products: { connect: { id: productId } },
			users: { connect: { id: 1 } },
			diagram_data: {
				nodes: [
					// Exact slug match against `component_templates.slug`.
					{
						id: "db",
						data: {
							label: "Postgres",
							type: "datastore",
							technology: "postgresql",
						},
					},
					// Short-form technology ("aws-sqs") that only prefix-matches
					// the real library slug ("aws-sqs-sns") — the case this
					// session's fix addresses.
					{
						id: "queue",
						data: { label: "Queue", type: "datastore", technology: "aws-sqs" },
					},
					// No technology set at all — must not error, must report empty.
					{ id: "api", data: { label: "API", type: "process" } },
				],
				edges: [],
			},
		},
	});
	diagramId = diagram.id;
});

afterAll(async () => {
	await prisma.diagrams.delete({ where: { id: diagramId } }).catch(() => {});
	await prisma.products.delete({ where: { id: productId } }).catch(() => {});
});

describe("getDiagramContext component-template matching", () => {
	test("exact slug match surfaces curated threats/mitigations", async () => {
		const result = (await getDiagramContext(deps())) as {
			elements: {
				id: string;
				component_template: string | null;
				component_threats: unknown[];
			}[];
		};
		const db = result.elements.find((e) => e.id === "db");
		expect(db?.component_template).toBe("PostgreSQL");
		expect(db?.component_threats.length).toBeGreaterThan(0);
	});

	test("prefix match ('aws-sqs' -> 'aws-sqs-sns') still resolves a component", async () => {
		const result = (await getDiagramContext(deps())) as {
			elements: {
				id: string;
				component_template: string | null;
				component_threats: unknown[];
			}[];
		};
		const queue = result.elements.find((e) => e.id === "queue");
		expect(queue?.component_template).toBe("AWS SQS / SNS");
		expect(queue?.component_threats.length).toBeGreaterThan(0);
	});

	test("element with no technology gets no curated threats, no error", async () => {
		const result = (await getDiagramContext(deps())) as {
			elements: {
				id: string;
				component_template: string | null;
				component_threats: unknown[];
			}[];
		};
		const api = result.elements.find((e) => e.id === "api");
		expect(api?.component_template).toBeNull();
		expect(api?.component_threats).toEqual([]);
	});
});
