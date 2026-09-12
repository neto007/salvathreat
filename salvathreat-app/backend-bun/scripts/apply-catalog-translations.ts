/**
 * One-off script: applies the pt-BR translations generated for the seeded
 * (is_custom=false) threats/mitigations/component_templates catalog to the
 * name_pt/description_pt columns added in migration
 * 20260911175640_add_catalog_pt_translations.
 *
 * Input: a JSON file shaped { threats: [{id, name_pt, description_pt}],
 * mitigations: [...], components: [...] } — see
 * docs/i18n-catalog-translations.md for how it was generated.
 *
 * Usage: bun run scripts/apply-catalog-translations.ts <path-to-json>
 */
import { prisma } from "../src/database";

interface Item {
	id: number;
	name_pt: string;
	description_pt: string | null;
}

async function main() {
	const path = process.argv[2];
	if (!path) {
		console.error("Usage: bun run scripts/apply-catalog-translations.ts <path-to-json>");
		process.exit(1);
	}

	const data = (await Bun.file(path).json()) as {
		threats: Item[];
		mitigations: Item[];
		components: Item[];
	};

	let threatsUpdated = 0;
	for (const t of data.threats) {
		const result = await prisma.threats.updateMany({
			where: { id: t.id, is_custom: false },
			data: { name_pt: t.name_pt, description_pt: t.description_pt },
		});
		threatsUpdated += result.count;
	}

	let mitigationsUpdated = 0;
	for (const m of data.mitigations) {
		const result = await prisma.mitigations.updateMany({
			where: { id: m.id, is_custom: false },
			data: { name_pt: m.name_pt, description_pt: m.description_pt },
		});
		mitigationsUpdated += result.count;
	}

	let componentsUpdated = 0;
	for (const ct of data.components) {
		const result = await prisma.component_templates.updateMany({
			where: { id: ct.id, is_custom: false },
			data: { name_pt: ct.name_pt, description_pt: ct.description_pt },
		});
		componentsUpdated += result.count;
	}

	console.log(
		`Updated: ${threatsUpdated}/${data.threats.length} threats, ${mitigationsUpdated}/${data.mitigations.length} mitigations, ${componentsUpdated}/${data.components.length} components.`,
	);
}

main()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error(err);
		process.exit(1);
	});
