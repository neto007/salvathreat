/**
 * Port of `backend/app/database.py`.
 *
 * Prisma 7 requires an explicit driver adapter at runtime (the classic
 * `datasource { url = env(...) }` in schema.prisma was removed — see
 * prisma.config.ts). We build the `pg.Pool` ourselves from `settings`, which
 * keeps env var parsing centralized in `config.ts` instead of duplicated
 * between the app and the Prisma config file.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { settings } from "./config";

const pool = new Pool({ connectionString: settings.databaseUrl });
const adapter = new PrismaPg(pool);

export const prisma = new PrismaClient({ adapter });

export async function checkDatabaseConnection(): Promise<boolean> {
	try {
		await prisma.$queryRaw`SELECT 1`;
		return true;
	} catch {
		return false;
	}
}
