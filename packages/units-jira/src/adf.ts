/**
 * Atlassian Document Format (ADF) helpers.
 *
 * Jira Cloud stores issue descriptions, comments and textarea custom fields as
 * ADF — a JSON node tree, NOT markdown or plain text
 * (https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/).
 * If a unit sends a bare string where Jira expects ADF, the call is rejected or
 * the text renders escaped. So every rich-text field passes through `toADF`.
 *
 * v1 scope: accept either (a) a value that is ALREADY an ADF doc — passed
 * through untouched, for power users pasting raw ADF — or (b) plain text, which
 * we convert to a minimal valid doc: blank-line-separated paragraphs, with
 * single newlines becoming hardBreaks. We deliberately do not parse markdown
 * syntax yet; that can layer on later without changing call sites.
 */

export interface AdfDoc {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

interface AdfNode {
  type: string;
  content?: AdfNode[];
  text?: string;
  [k: string]: unknown;
}

/** True when `value` already looks like an ADF document. */
export function isAdfDoc(value: unknown): value is AdfDoc {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'doc' &&
    Array.isArray((value as { content?: unknown }).content)
  );
}

/**
 * Flatten an ADF document (or any node) back to plain text for friendly,
 * id-free trigger output — paragraphs/headings become newline-separated lines.
 */
export function adfToText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const node = value as AdfNode;
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  if (node.type === 'hardBreak') return '\n';
  const children = Array.isArray(node.content) ? node.content.map(adfToText).join('') : '';
  // Block nodes end with a newline so paragraphs/list items don't run together.
  const block = node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem';
  return block ? `${children}\n` : children;
}

/** Turn one paragraph's text into inline nodes, single \n → hardBreak. */
function inlineNodes(paragraph: string): AdfNode[] {
  const lines = paragraph.split('\n');
  const nodes: AdfNode[] = [];
  lines.forEach((line, i) => {
    if (i > 0) nodes.push({ type: 'hardBreak' });
    // ADF text nodes must be non-empty; skip empties (the hardBreak carries the line).
    if (line.length > 0) nodes.push({ type: 'text', text: line });
  });
  return nodes;
}

/**
 * Convert a string (or pass through existing ADF) to an ADF document.
 * Empty/blank input yields a valid doc with a single empty paragraph.
 */
export function toADF(input: unknown): AdfDoc {
  if (isAdfDoc(input)) return input;
  // Only strings are converted; any other non-ADF value yields an empty doc.
  const text = typeof input === 'string' ? input : '';

  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+$/g, ''))
    .filter((p) => p.length > 0);

  if (paragraphs.length === 0) {
    return { type: 'doc', version: 1, content: [{ type: 'paragraph' }] };
  }

  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => {
      const inline = inlineNodes(p);
      return inline.length > 0 ? { type: 'paragraph', content: inline } : { type: 'paragraph' };
    }),
  };
}
