/**
 * Local typed wrappers around `@ncb/auth/client`. The portable `AuthClient`
 * cast in the package loses the React hook call signatures, so we re-type
 * the bits the web app uses.
 */
import { authClient } from '@ncb/auth/client';

export interface SessionShape {
  data: {
    user: { id: string; email: string; name: string };
    session: { id: string; activeOrganizationId: string | null };
  } | null;
  isPending: boolean;
}

const client = authClient as unknown as {
  useSession: () => SessionShape;
};

export function useSession(): SessionShape {
  return client.useSession();
}
