// Acronyms that should stay fully uppercased in a humanized label.
const LABEL_ACRONYMS = new Set([
  'id',
  'url',
  'uri',
  'api',
  'ip',
  'sql',
  'json',
  'html',
  'css',
  'http',
  'https',
  'ssl',
  'sku',
  'utc',
  'crm',
  'sms',
]);

/**
 * Turn a raw identifier (a field key, unit key, or pack key) into a readable
 * label: `spreadsheetId` → "Spreadsheet ID", `create_row` → "Create Row",
 * `google-sheets` → "Google Sheets". Splits on camelCase / snake_case /
 * kebab-case boundaries, Title-Cases each word, and keeps known acronyms upper.
 *
 * This is a FALLBACK for when a unit author didn't supply a friendly `title` /
 * `displayName`; it stops raw identifiers from leaking into the builder UI.
 */
export function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) =>
      LABEL_ACRONYMS.has(w.toLowerCase())
        ? w.toUpperCase()
        : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join(' ');
}
