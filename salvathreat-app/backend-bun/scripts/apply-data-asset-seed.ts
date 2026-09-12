/**
 * One-off script: seeds the starter data-asset catalog (common named data
 * types — see prisma/seed-data/data-assets-seed.json) if they don't already
 * exist — idempotent (matched by name, case-insensitive), safe to re-run on
 * every boot, same pattern as apply-catalog-expansion.ts.
 *
 * Usage: bun run scripts/apply-data-asset-seed.ts [path-to-json]
 * Defaults to prisma/seed-data/data-assets-seed.json.
 */
import { prisma } from "../src/database";

interface SeedEntry {
	name: string;
	description: string;
	tags: string[];
}

async function main() {
	const path = process.argv[2] ?? "prisma/seed-data/data-assets-seed.json";
	const entries = (await Bun.file(path).json()) as SeedEntry[];

	let created = 0;
	for (const entry of entries) {
		const existing = await prisma.data_assets.findFirst({
			where: { name: { equals: entry.name, mode: "insensitive" } },
		});
		if (existing) continue;
		await prisma.data_assets.create({
			data: {
				name: entry.name,
				description: entry.description,
				tags: entry.tags,
				created_by: null,
			},
		});
		created++;
	}

	console.log(`Data assets: ${created} created (${entries.length} total in seed file).`);
}

main()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error(err);
		process.exit(1);
	});
