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
		// `category` is what the system prompt's curated-threat relevance
		// check reasons over (e.g. only propose an "Injection"-category id
		// when a data-store-touching flow supports it) — without it the
		// model would only have an English name string to go on.
		const dbThreats = (db?.component_threats ?? []) as {
			category: string | null;
		}[];
		expect(dbThreats.every((t) => "category" in t)).toBe(true);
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

describe("getDiagramContext component-template threats are scoped to the active framework", () => {
	// "postgresql"'s curated set spans 4 frameworks (STRIDE 11, OWASP Top 10
	// 10, PASTA 5, LINDDUN 4) — a live analysis observed exactly this kind of
	// template push a diagram's request past a local model's context window,
	// and separately save an out-of-framework threat into a single-framework
	// model. `frameworkId: null` (STEP -1, before a framework is chosen) must
	// keep the old unfiltered behavior so nothing regresses for that path.
	const STRIDE = 1;
	const OWASP_TOP_10 = 3;

	test("frameworkId unset (pre-STEP -1) returns every framework's curated threats, unfiltered", async () => {
		const result = (await getDiagramContext(deps({ frameworkId: null }))) as {
			elements: { id: string; component_threats: unknown[] }[];
		};
		const db = result.elements.find((e) => e.id === "db");
		expect(db?.component_threats.length).toBe(11 + 10 + 5 + 4);
	});

	test("frameworkId set to STRIDE returns only STRIDE's 11 curated threats", async () => {
		const result = (await getDiagramContext(deps({ frameworkId: STRIDE }))) as {
			elements: {
				id: string;
				component_threats: { id: number; name: string }[];
			}[];
		};
		const db = result.elements.find((e) => e.id === "db");
		expect(db?.component_threats.length).toBe(11);

		const idsInDb = await prisma.threats.findMany({
			where: { id: { in: db?.component_threats.map((t) => t.id) ?? [] } },
			select: { framework_id: true },
		});
		expect(idsInDb.every((t) => t.framework_id === STRIDE)).toBe(true);
	});

	test("frameworkId set to a different framework (OWASP Top 10) returns that framework's 10, not STRIDE's", async () => {
		const result = (await getDiagramContext(
			deps({ frameworkId: OWASP_TOP_10 }),
		)) as {
			elements: { id: string; component_threats: { id: number }[] }[];
		};
		const db = result.elements.find((e) => e.id === "db");
		expect(db?.component_threats.length).toBe(10);
	});

	test("an element with no curated threats in the active framework reports an empty array, not an error", async () => {
		// SageMaker's curated set has no LINDDUN entries (see earlier live check:
		// MAESTRO, OWASP LLM Top 10, STRIDE, VAST only) — a framework with zero
		// matches must behave like "no technology match", not throw. A dedicated
		// diagram, not the shared fixture above, so this never mutates state
		// other tests in this file depend on.
		const diagram = await prisma.diagrams.create({
			data: {
				name: "bun-test-component-context-sagemaker-diagram",
				products: { connect: { id: productId } },
				users: { connect: { id: 1 } },
				diagram_data: {
					nodes: [
						{
							id: "sm",
							data: {
								label: "SageMaker",
								type: "process",
								technology: "aws-sagemaker",
							},
						},
					],
					edges: [],
				},
			},
		});
		try {
			const LINDDUN = 4;
			const result = (await getDiagramContext(
				deps({ diagramId: diagram.id, frameworkId: LINDDUN }),
			)) as {
				elements: {
					id: string;
					component_template: string | null;
					component_threats: unknown[];
				}[];
			};
			const sm = result.elements.find((e) => e.id === "sm");
			expect(sm?.component_template).not.toBeNull();
			expect(sm?.component_threats).toEqual([]);
		} finally {
			await prisma.diagrams
				.delete({ where: { id: diagram.id } })
				.catch(() => {});
		}
	});
});
