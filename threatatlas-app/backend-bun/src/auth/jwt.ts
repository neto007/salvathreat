/**
 * Port of `backend/app/auth/jwt.py`.
 *
 * Same `SECRET_KEY`, same algorithm (HS256), same claim shape (`{sub, exp}`)
 * as the Python backend — a token issued by one backend must validate on the
 * other during the parity period. Verified against a real token from
 * `POST /api/auth/login` on the Python backend.
 */
import { jwtVerify, SignJWT } from "jose";
import { settings } from "../config";

const secret = new TextEncoder().encode(settings.secretKey);

export async function createAccessToken(
	data: Record<string, unknown>,
	expiresInMinutes: number = settings.accessTokenExpireMinutes,
): Promise<string> {
	const expSeconds = Math.floor(Date.now() / 1000) + expiresInMinutes * 60;
	return new SignJWT({ ...data, exp: expSeconds })
		.setProtectedHeader({ alg: settings.algorithm })
		.sign(secret);
}

export class InvalidToken extends Error {}

export async function decodeAccessToken(
	token: string,
): Promise<Record<string, unknown>> {
	try {
		const { payload } = await jwtVerify(token, secret, {
			algorithms: [settings.algorithm],
		});
		return payload;
	} catch (err) {
		throw new InvalidToken(
			err instanceof Error ? err.message : "invalid token",
		);
	}
}
