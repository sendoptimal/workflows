/**
 * Shared Fathom REST helpers.
 * Base URL: https://api.fathom.ai/external/v1  (docs: https://developers.fathom.ai/)
 * OAuth user token is sent as a Bearer credential.
 */
import { getAccessToken } from '@ncb/sdk';

export const FATHOM_API = 'https://api.fathom.ai/external/v1';

/** Auth header for a Fathom REST call. */
export function fhHeaders(connection: unknown): Record<string, string> {
  return { Authorization: `Bearer ${getAccessToken(connection)}` };
}

/** Auth + JSON content-type for write calls. */
export function fhJsonHeaders(connection: unknown): Record<string, string> {
  return { ...fhHeaders(connection), 'Content-Type': 'application/json' };
}
