import { describe, it, expect } from 'vitest';
import { resolveExpressions } from '../resolver.js';

describe('resolveExpressions', () => {
  const steps = {
    a: { output: { name: 'Meera', tier: 'Standard', meta: { age: 30 } } },
    b: { output: 42 },
  };
  // Walker stores raw outputs keyed by node id; tests use full {{ steps.a.output... }}.
  const flat = { a: steps.a.output, b: steps.b.output };

  it('substitutes a full-string single expression and preserves type', () => {
    expect(resolveExpressions('{{ steps.a.output.meta.age }}', flat)).toBe(30);
    expect(resolveExpressions('{{ steps.a.output.meta }}', flat)).toEqual({ age: 30 });
  });

  it('interpolates within a larger string and stringifies non-strings', () => {
    expect(resolveExpressions('hi {{ steps.a.output.name }} #{{ steps.b.output }}', flat)).toBe(
      'hi Meera #42',
    );
  });

  it('walks objects and arrays recursively', () => {
    const tree = {
      to: '{{ steps.a.output.name }}',
      tags: ['{{ steps.a.output.tier }}', 'static'],
      nested: { n: '{{ steps.b.output }}' },
    };
    expect(resolveExpressions(tree, flat)).toEqual({
      to: 'Meera',
      tags: ['Standard', 'static'],
      nested: { n: 42 },
    });
  });

  it('returns empty string for missing paths in interpolation, undefined for full-string', () => {
    expect(resolveExpressions('hi {{ steps.a.output.nope }}', flat)).toBe('hi ');
    expect(resolveExpressions('{{ steps.x.output }}', flat)).toBeUndefined();
  });

  it('passes through values that contain no expressions', () => {
    expect(resolveExpressions(123, flat)).toBe(123);
    expect(resolveExpressions(null, flat)).toBeNull();
    expect(resolveExpressions('plain', flat)).toBe('plain');
  });
});
