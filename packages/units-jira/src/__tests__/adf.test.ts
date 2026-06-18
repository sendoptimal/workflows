import { describe, it, expect } from 'vitest';
import { toADF, isAdfDoc, adfToText } from '../adf.js';

describe('toADF', () => {
  it('wraps plain text in a single paragraph', () => {
    expect(toADF('hello world')).toEqual({
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] }],
    });
  });

  it('splits blank-line-separated paragraphs', () => {
    const doc = toADF('one\n\ntwo');
    expect(doc.content).toHaveLength(2);
    expect(doc.content[0]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'one' }] });
    expect(doc.content[1]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'two' }] });
  });

  it('turns single newlines into hardBreaks', () => {
    const doc = toADF('a\nb');
    expect(doc.content[0]).toEqual({
      type: 'paragraph',
      content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }],
    });
  });

  it('never emits empty text nodes (ADF rejects them)', () => {
    const doc = toADF('a\n\n\nb');
    const texts = JSON.stringify(doc);
    expect(texts).not.toContain('"text":""');
  });

  it('returns a valid empty doc for blank input', () => {
    expect(toADF('')).toEqual({ type: 'doc', version: 1, content: [{ type: 'paragraph' }] });
    expect(toADF(null)).toEqual({ type: 'doc', version: 1, content: [{ type: 'paragraph' }] });
  });

  it('passes through a value that is already an ADF doc', () => {
    const raw = { type: 'doc' as const, version: 1 as const, content: [{ type: 'rule' }] };
    expect(toADF(raw)).toBe(raw);
  });
});

describe('adfToText', () => {
  it('extracts plain text from an ADF doc, paragraphs newline-separated', () => {
    const doc = toADF('one\n\ntwo');
    expect(adfToText(doc).trim()).toBe('one\ntwo');
  });

  it('round-trips a multi-line paragraph (hardBreaks → newlines)', () => {
    expect(adfToText(toADF('a\nb')).trim()).toBe('a\nb');
  });

  it('returns a string for non-ADF input', () => {
    expect(adfToText('plain')).toBe('plain');
    expect(adfToText(null)).toBe('');
    expect(adfToText(42)).toBe('');
  });
});

describe('isAdfDoc', () => {
  it('recognises a doc with content array', () => {
    expect(isAdfDoc({ type: 'doc', version: 1, content: [] })).toBe(true);
  });
  it('rejects strings and non-doc objects', () => {
    expect(isAdfDoc('hi')).toBe(false);
    expect(isAdfDoc({ type: 'paragraph' })).toBe(false);
    expect(isAdfDoc(null)).toBe(false);
  });
});
