import { defineConfig } from "prisma/config";

// Prisma 7 moved the datasource URL out of schema.prisma and into this config
// file. This is used by the CLI only (introspection, migrate, studio) — the
// running app builds its own `pg.Pool` from `src/config.ts` (single source of
// truth for env var parsing, mirroring `app/config.py`'s `database_url`).
export default defineConfig({
	schema: "prisma/schema.prisma",
	datasource: {
		url:
			process.env.DATABASE_URL ??
			"postgresql://threatatlas:threatatlas_dev@localhost:5432/threatatlas",
	},
});
