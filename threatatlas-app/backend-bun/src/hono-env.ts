/** Shared Hono `Variables` type — every `c.set`/`c.get` key used across the app. */
import type { Logger } from "pino";
import type { AuthUser } from "./auth/types";

export interface AppVariables {
	logger: Logger;
	authUser: AuthUser;
}

export type AppEnv = { Variables: AppVariables };
