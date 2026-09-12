/**
 * One-off script: creates the catalog additions from the base-catalog
 * expansion (new predefined threats/mitigations, a new framework, and
 * their links to existing component templates) if they don't already
 * exist — idempotent, safe to re-run on every boot.
 *
 * Unlike apply-catalog-translations.ts (which patches name_pt/description_pt
 * on rows assumed to already exist), this script can also CREATE rows, so it
 * matches by natural key (framework name, threat/mitigation name + framework)
 * instead of numeric id — ids aren't stable across a freshly seeded database.
 *
 * Input: a JSON file shaped like prisma/seed-data/catalog-expansion.json.
 *
 * Usage: bun run scripts/apply-catalog-expansion.ts <path-to-json>
 */
import { prisma } from "../src/database";

interface EntrySrc {
	name: string;
	name_pt: string;
	category: string;
	description: string;
	description_pt: string;
	framework: string;
}

interface ComponentLink {
	slug: string;
	threats: string[];
	mitigations: string[];
}

interface NewComponent {
	name: string;
	name_pt: string;
	slug: string;
	category: string;
	node_type: string;
	icon: string;
	description: string;
	description_pt: string;
	threats: string[];
	mitigations: string[];
}

interface ExpansionData {
	frameworks: Record<string, { name: string; description: string } | null>;
	threats: EntrySrc[];
	mitigations: EntrySrc[];
	component_links: ComponentLink[];
	new_components?: NewComponent[];
}

async function main() {
	const path = process.argv[2];
	if (!path) {
		console.error("Usage: bun run scripts/apply-catalog-expansion.ts <path-to-json>");
		process.exit(1);
	}

	const data = (await Bun.file(path).json()) as ExpansionData;

	// Resolve each named framework key to a real framework_id. `null` entries
	// (e.g. "OWASP Top 10") must already exist in the DB — this script only
	// creates the specific new framework(s) that carry their own definition.
	const frameworkIds: Record<string, number> = {};
	for (const [key, def] of Object.entries(data.frameworks)) {
		if (def) {
			const existing = await prisma.frameworks.findUnique({ where: { name: def.name } });
			frameworkIds[key] = existing
				? existing.id
				: (
						await prisma.frameworks.create({
							data: { name: def.name, description: def.description, is_custom: false, user_id: null },
						})
					).id;
		} else {
			const found = await prisma.frameworks.findFirst({ where: { name: key } });
			if (!found) {
				console.error(`Required framework "${key}" not found — skipping items that depend on it.`);
				continue;
			}
			frameworkIds[key] = found.id;
		}
	}

	let threatsCreated = 0;
	const threatIdByName = new Map<string, number>();
	for (const t of data.threats) {
		const framework_id = frameworkIds[t.framework];
		if (framework_id === undefined) continue;
		let row = await prisma.threats.findFirst({ where: { name: t.name, framework_id } });
		if (!row) {
			row = await prisma.threats.create({
				data: {
					name: t.name,
					category: t.category,
					description: t.description,
					framework_id,
					is_custom: false,
					user_id: null,
				},
			});
			threatsCreated++;
		}
		await prisma.threats.update({
			where: { id: row.id },
			data: { name_pt: t.name_pt, description_pt: t.description_pt },
		});
		threatIdByName.set(t.name, row.id);
	}

	let mitigationsCreated = 0;
	const mitigationIdByName = new Map<string, number>();
	for (const m of data.mitigations) {
		const framework_id = frameworkIds[m.framework];
		if (framework_id === undefined) continue;
		let row = await prisma.mitigations.findFirst({ where: { name: m.name, framework_id } });
		if (!row) {
			row = await prisma.mitigations.create({
				data: {
					name: m.name,
					category: m.category,
					description: m.description,
					framework_id,
					is_custom: false,
					user_id: null,
				},
			});
			mitigationsCreated++;
		}
		await prisma.mitigations.update({
			where: { id: row.id },
			data: { name_pt: m.name_pt, description_pt: m.description_pt },
		});
		mitigationIdByName.set(m.name, row.id);
	}

	let linksCreated = 0;
	for (const link of data.component_links) {
		const component = await prisma.component_templates.findUnique({ where: { slug: link.slug } });
		if (!component) {
			console.error(`Component slug "${link.slug}" not found — skipping its links.`);
			continue;
		}
		const threatIds = link.threats.map((n) => threatIdByName.get(n)).filter((id): id is number => id !== undefined);
		const mitigationIds = link.mitigations
			.map((n) => mitigationIdByName.get(n))
			.filter((id): id is number => id !== undefined);

		const tResult = await prisma.component_template_threats.createMany({
			data: threatIds.map((threat_id) => ({ component_id: component.id, threat_id })),
			skipDuplicates: true,
		});
		const mResult = await prisma.component_template_mitigations.createMany({
			data: mitigationIds.map((mitigation_id) => ({ component_id: component.id, mitigation_id })),
			skipDuplicates: true,
		});
		linksCreated += tResult.count + mResult.count;
	}

	let componentsCreated = 0;
	for (const nc of data.new_components ?? []) {
		let component = await prisma.component_templates.findUnique({ where: { slug: nc.slug } });
		if (!component) {
			component = await prisma.component_templates.create({
				data: {
					name: nc.name,
					slug: nc.slug,
					category: nc.category,
					node_type: nc.node_type,
					icon: nc.icon,
					description: nc.description,
					threats: [],
					mitigations: [],
					is_custom: false,
					created_by: null,
				},
			});
			componentsCreated++;
		}
		await prisma.component_templates.update({
			where: { id: component.id },
			data: { name_pt: nc.name_pt, description_pt: nc.description_pt },
		});

		const threatIds = nc.threats.map((n) => threatIdByName.get(n)).filter((id): id is number => id !== undefined);
		const mitigationIds = nc.mitigations
			.map((n) => mitigationIdByName.get(n))
			.filter((id): id is number => id !== undefined);
		await prisma.component_template_threats.createMany({
			data: threatIds.map((threat_id) => ({ component_id: component.id, threat_id })),
			skipDuplicates: true,
		});
		await prisma.component_template_mitigations.createMany({
			data: mitigationIds.map((mitigation_id) => ({ component_id: component.id, mitigation_id })),
			skipDuplicates: true,
		});
	}

	console.log(
		`Threats: ${threatsCreated} created (${data.threats.length} total). Mitigations: ${mitigationsCreated} created (${data.mitigations.length} total). Component links: ${linksCreated} created. New components: ${componentsCreated} created (${(data.new_components ?? []).length} total).`,
	);
}

main()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error(err);
		process.exit(1);
	});
