/**
 * Port of `backend/app/auth/password.py`.
 *
 * `Bun.password` verifies `$2b$`-prefixed bcrypt hashes produced by Python's
 * `bcrypt` package natively — confirmed against a real hash from the running
 * Postgres database (`admin@acme.com`'s password), so existing users can log
 * in against this backend without a rehash migration.
 */

export async function verifyPassword(
	plainPassword: string,
	hashedPassword: string,
): Promise<boolean> {
	return Bun.password.verify(plainPassword, hashedPassword);
}

export async function getPasswordHash(password: string): Promise<string> {
	return Bun.password.hash(password, { algorithm: "bcrypt", cost: 12 });
}
