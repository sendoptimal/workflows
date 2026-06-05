/**
 * @ncb/auth — barrel. Prefer importing from the explicit subpaths:
 *   - '@ncb/auth/server' from apps/api (Node-only; reads env, talks to Prisma)
 *   - '@ncb/auth/client' from apps/web (React; uses NEXT_PUBLIC_APP_URL)
 *
 * The root entry re-exports only environment-agnostic types, so importing it
 * from either side is safe.
 */
export const AUTH_PACKAGE_VERSION = '0.0.0';
export type { Auth } from './server.js';
export type { AuthClient } from './client.js';
