/**
 * @ncb/auth/client — Better Auth React client.
 *
 * Used by apps/web. Configured with the same plugins as the server
 * (organization, passkey, twoFactor) so client method types line up.
 */
import { createAuthClient } from 'better-auth/react';
import type {
  AuthClient as BetterAuthClientInstance,
  BetterAuthClientOptions,
} from 'better-auth/client';
import { organizationClient, twoFactorClient } from 'better-auth/client/plugins';
import { passkeyClient } from '@better-auth/passkey/client';

// Cast to the portable `AuthClient` type to dodge TS2883 (inferred type
// references zod internals that can't be named cross-package).
export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_APP_URL,
  plugins: [organizationClient(), passkeyClient(), twoFactorClient()],
}) as unknown as BetterAuthClientInstance<BetterAuthClientOptions>;

export type AuthClient = BetterAuthClientInstance<BetterAuthClientOptions>;
