import { describe, it, expect } from 'vitest';
import { buildMultipart } from '../units.js';
import { pollNewById } from '../triggers.js';

describe('buildMultipart()', () => {
  it('wraps content in a single file part with a boundary', () => {
    const { body, contentType } = buildMultipart(
      'report.csv',
      new TextEncoder().encode('a,b\n1,2'),
    );
    const text = new TextDecoder().decode(body);
    const boundary = contentType.split('boundary=')[1]!;
    expect(contentType).toMatch(/^multipart\/form-data; boundary=----workflowsBoundary/);
    expect(text).toContain(`--${boundary}\r\n`);
    expect(text).toContain('Content-Disposition: form-data; name="file"; filename="report.csv"');
    expect(text).toContain('a,b\n1,2');
    expect(text.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true);
  });

  it('strips quotes/newlines from the filename (header injection guard)', () => {
    const { body } = buildMultipart('a"b\nc.txt', new Uint8Array());
    expect(new TextDecoder().decode(body)).toContain('filename="abc.txt"');
  });
});

describe('pollNewById() id watermark', () => {
  it('baselines on the first poll (cursor null) and emits nothing', () => {
    const r = pollNewById([{ id: '1' }, { id: '2' }, { id: '5' }], null);
    expect(r.items).toEqual([]);
    expect(r.nextCursor).toBe('5');
  });

  it('emits only ids greater than the cursor, ascending', () => {
    const r = pollNewById([{ id: '5' }, { id: '7' }, { id: '6' }], '5');
    expect(r.items.map((i) => i.id)).toEqual(['6', '7']);
    expect(r.nextCursor).toBe('7');
  });

  it('emits nothing when no id exceeds the cursor', () => {
    const r = pollNewById([{ id: '3' }, { id: '5' }], '5');
    expect(r.items).toEqual([]);
    expect(r.nextCursor).toBe('5');
  });
});
