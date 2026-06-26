import { describe, expect, it } from 'vitest';
import pack from '../index.js';
import { workflowsAiUnits } from '../units.js';
import { parseJsonLoose, stripThinking } from '../bedrock.js';
import { classifySystem, dataBlock, extractSystem, generateSystem } from '../prompts.js';

describe('AI by Workflows pack', () => {
  it('is a no-auth, ai-category node with three actions', () => {
    expect(pack.key).toBe('workflows_ai');
    const units = workflowsAiUnits;
    expect(units.map((u) => u.key)).toEqual(['ai_generate', 'ai_extract', 'ai_classify']);
    for (const u of units) {
      expect(u.category).toBe('ai');
      // First-party node — must NOT require a user connection.
      expect((u as { auth?: unknown }).auth).toBeUndefined();
    }
  });
});

describe('stripThinking()', () => {
  it('removes DeepSeek-R1 <think> reasoning', () => {
    expect(stripThinking('<think>reasoning here</think>Hello')).toBe('Hello');
    expect(stripThinking('plain answer')).toBe('plain answer');
  });
});

describe('parseJsonLoose()', () => {
  it('parses a bare object', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
  });
  it('strips reasoning then parses', () => {
    expect(parseJsonLoose('<think>hmm</think>{"ok":true}')).toEqual({ ok: true });
  });
  it('unwraps a fenced code block', () => {
    expect(parseJsonLoose('```json\n{"x":"y"}\n```')).toEqual({ x: 'y' });
  });
  it('slices the JSON out of surrounding prose', () => {
    expect(parseJsonLoose('Here you go: {"n":2} done')).toEqual({ n: 2 });
  });
  it('throws on non-JSON', () => {
    expect(() => parseJsonLoose('not json at all')).toThrow();
  });
});

describe('prompt templates', () => {
  it('extractSystem lists fields and forbids invention', () => {
    const s = extractSystem(
      [
        { name: 'email', type: 'string', description: 'best contact' },
        { name: 'budget', type: 'number' },
      ],
      'be strict',
    );
    expect(s).toContain('"email": string');
    expect(s).toContain('"budget": number');
    expect(s).toContain('Never guess or invent');
    expect(s).toContain('be strict');
  });

  it('classifySystem lists categories and enforces labels', () => {
    const single = classifySystem([{ label: 'Sales' }, { label: 'Support' }], false);
    expect(single).toContain('- Sales');
    expect(single).toContain('"category"');
    const multi = classifySystem([{ label: 'A' }, { label: 'B' }], true);
    expect(multi).toContain('"categories"');
  });

  it('generateSystem falls back to a default', () => {
    expect(generateSystem('  ')).toContain('automation workflow');
    expect(generateSystem('Be a pirate.')).toBe('Be a pirate.');
  });

  it('dataBlock wraps content as untrusted DATA', () => {
    expect(dataBlock('hi')).toBe('<DATA>\nhi\n</DATA>');
  });
});
