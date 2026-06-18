/**
 * Shared Mailgun HTTP helpers used by both units and triggers.
 *
 * Mailgun authenticates with HTTP Basic auth (username `api`, password the
 * private key) and is region-split: a domain created in the EU region must use
 * the EU host, or every call returns 401 (which looks deceptively like a bad
 * key). `mailgunHint` turns that — and the sandbox authorized-recipient
 * gotcha — into actionable guidance appended to the user-facing error.
 */
import { getConnectionField, requireConnectionField } from '@ncb/sdk';
import type { AssertOkOptions } from '@ncb/sdk';

/** Regional API host. EU domains 401 on the US host and vice-versa. */
export function baseUrl(connection: unknown): string {
  const region = getConnectionField(connection, 'region') ?? 'us';
  return region === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net';
}

/** Mailgun Basic auth header: base64("api:<apiKey>"). */
export function authHeader(connection: unknown): string {
  const key = requireConnectionField(connection, 'apiKey', 'Mailgun API key');
  return `Basic ${Buffer.from(`api:${key}`).toString('base64')}`;
}

export function requireDomain(connection: unknown): string {
  return requireConnectionField(connection, 'domain', 'Mailgun domain');
}

/** Whether the connection's domain is a Mailgun sandbox (send restrictions apply). */
export function isSandboxDomain(connection: unknown): boolean {
  const domain = getConnectionField(connection, 'domain') ?? '';
  return /^sandbox[0-9a-f]+\.mailgun\.org$/i.test(domain);
}

/** Provider-specific guidance appended to HTTP error messages (see assertOk). */
export const mailgunHint: NonNullable<AssertOkOptions['hint']> = (status, bodyText) => {
  if (status === 401) {
    return 'check your API key; if your domain is in the EU region set Region = EU on the connection (EU domains 401 on the US host)';
  }
  if (status === 400 && /authorized recipient/i.test(bodyText)) {
    return 'Mailgun sandbox domains can only send to Authorized Recipients — add the recipient in the Mailgun dashboard, or connect a verified domain';
  }
  return undefined;
};
