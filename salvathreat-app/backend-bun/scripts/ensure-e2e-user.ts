/**
 * One-off script: creates (or resets the password of) a dedicated Playwright
 * E2E test user. Never touches a real user's account — a fixed, test-only
 * email keeps this fully isolated from whatever accounts already exist in
 * the target database. Idempotent (upsert by email), same pattern as the
 * other apply-*.ts scripts.
 *
 * Usage: E2E_PASSWORD=... bun run scripts/ensure-e2e-user.ts [email]
 * Defaults to E2E_EMAIL or "e2e-test@salvathreat.local".
 */
import { prisma } from "../src/database";
import { getPasswordHash } from "../src/auth/password";

async function main() {
	const email = process.argv[2] ?? process.env.E2E_EMAIL ?? "e2e-test@salvathreat.local";
	const password = process.env.E2E_PASSWORD;
	if (!password) {
		console.error("E2E_PASSWORD env var is required.");
		process.exit(1);
	}

	const hashed_password = await getPasswordHash(password);
	await prisma.users.upsert({
		where: { email },
		create: {
			email,
			username: "e2e-test",
			hashed_password,
			full_name: "E2E Test User",
			is_active: true,
			is_superuser: false,
			// "standard", not "admin" — admin would make this synthetic user show
			// up in every product's member list ("owner + all admins"), which
			// broke collaborators.test.ts on this shared dev DB. None of the E2E
			// specs need admin privileges.
			role: "standard",
		},
		update: { hashed_password, is_active: true, role: "standard" },
	});

	console.log(`E2E test user ready: ${email}`);
}

main()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error(err);
		process.exit(1);
	});
