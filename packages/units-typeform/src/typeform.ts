/**
 * Shared Typeform REST helpers.
 *
 * All requests use the OAuth user token as a Bearer credential.
 * Base URL: https://api.typeform.com  (docs: https://www.typeform.com/developers/)
 */
import { getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem } from '@ncb/sdk';

export const TYPEFORM_API = 'https://api.typeform.com';

/** Standard headers for a Typeform REST call. */
export function tfHeaders(connection: unknown): Record<string, string> {
  return {
    Authorization: `Bearer ${getAccessToken(connection)}`,
    'Content-Type': 'application/json',
  };
}

/**
 * loadOptions for a form picker. Lists the connected account's forms
 * (newest-updated first). Docs:
 * https://www.typeform.com/developers/create/reference/retrieve-forms/
 */
export async function loadFormOptions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const res = await ctx.fetch(`${TYPEFORM_API}/forms?page_size=200`, {
    headers: tfHeaders(ctx.connection),
  });
  if (res.status < 200 || res.status >= 300) return [];
  const body = await res.json<{ items?: { id?: string; title?: string }[] }>();
  return (body.items ?? [])
    .filter((f): f is { id: string; title?: string } => Boolean(f.id))
    .map((f) => ({ label: f.title ?? f.id, value: f.id }));
}
