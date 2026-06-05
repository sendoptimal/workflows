/**
 * CLI entry for `@better-auth/cli generate`.
 *
 * The CLI needs to import the live Better Auth instance to know which plugins
 * (organization, passkey, twoFactor) are enabled so it can generate the right
 * tables. Runtime callers should keep using `getAuth()` from './server.js'.
 */
import { getAuth } from './src/server.js';

// Provide harmless defaults so importing the config doesn't throw when env
// vars are missing — the CLI never executes auth requests, it only reads the
// plugin list to generate schema.
process.env.BETTER_AUTH_SECRET ??= 'cli-stub-secret-dummy-min-32-chars-xxxxxxxxxxxx';
process.env.BETTER_AUTH_URL ??= 'http://localhost:4000';

export const auth = getAuth();
