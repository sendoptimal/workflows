/**
 * Strapi v5 REST helpers.
 *
 * Content endpoints live under `${baseUrl}/api/<pluralApiId>` and authenticate
 * with an API token: `Authorization: Bearer <token>`
 * (https://docs.strapi.io/cms/api/rest). Strapi v5 addresses a single document
 * by its string `documentId` (not the numeric id used in v4).
 */
import { requireConnectionField } from '@ncb/sdk';

/** Resolve the `/api` base URL and bearer token from a connection. */
export function strapiCreds(connection: unknown): { base: string; token: string } {
  const baseUrl = requireConnectionField(connection, 'baseUrl', 'Strapi URL');
  const token = requireConnectionField(connection, 'apiToken', 'Strapi API token');
  return { base: `${baseUrl.trim().replace(/\/+$/, '')}/api`, token };
}

export function authHeaders(token: string, json = true): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

/** The connection shape this pack receives (API-token auth scheme). */
export interface StrapiConnection {
  kind?: string;
  fields?: { baseUrl?: string; apiToken?: string };
}
