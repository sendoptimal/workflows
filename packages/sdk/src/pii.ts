/** PII tags drive audit-log redaction and GDPR-export classification. */
export const PII_TAGS = ['email', 'phone', 'name', 'address', 'ip', 'secret', 'other'] as const;
export type PiiTag = (typeof PII_TAGS)[number];

const PREFIX = 'PII:';

/**
 * Canonical marker to attach to a zod field via `.describe(pii('email'))`.
 * The engine parses it out of the schema to redact / classify automatically.
 */
export function pii(tag: PiiTag): string {
  return `${PREFIX}${tag}`;
}

/** Parse a describe() string; returns the tag if it's a PII marker, else null. */
export function parsePii(describe: string | undefined): PiiTag | null {
  if (!describe?.startsWith(PREFIX)) return null;
  const tag = describe.slice(PREFIX.length) as PiiTag;
  return (PII_TAGS as readonly string[]).includes(tag) ? tag : null;
}
