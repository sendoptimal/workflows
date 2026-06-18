import { describe, it, expect } from 'vitest';
import { lookupTable, pickFromList } from '../list-ops.js';
import { csvParse } from '../csv.js';

const lookup = (i: Record<string, unknown>) =>
  (
    lookupTable.run as (c: {
      inputs: Record<string, unknown>;
    }) => Promise<{ value: unknown; found: boolean }>
  )({ inputs: i });
const pick = (i: Record<string, unknown>) =>
  (
    pickFromList.run as (c: {
      inputs: Record<string, unknown>;
    }) => Promise<{ value: unknown; found: boolean }>
  )({ inputs: i });
const csv = (i: Record<string, unknown>) =>
  (
    csvParse.run as (c: {
      inputs: Record<string, unknown>;
    }) => Promise<{ headers: string[]; rows: unknown[]; count: number }>
  )({ inputs: i });

describe('lookup_table', () => {
  it('returns matched value', async () => {
    expect(await lookup({ key: 'US', table: { US: 'United States', IN: 'India' } })).toEqual({
      value: 'United States',
      found: true,
    });
  });
  it('coerces numeric keys', async () => {
    expect((await lookup({ key: 1, table: { '1': 'one' } })).value).toBe('one');
  });
  it('case-insensitive option', async () => {
    expect((await lookup({ key: 'us', table: { US: 'x' }, caseInsensitive: true })).value).toBe(
      'x',
    );
  });
  it('falls back when missing', async () => {
    expect(await lookup({ key: 'ZZ', table: { US: 'x' }, fallback: 'n/a' })).toEqual({
      value: 'n/a',
      found: false,
    });
  });
});

describe('pick_from_list', () => {
  it('picks by index incl. negative', async () => {
    expect((await pick({ list: ['a', 'b', 'c'], index: 1 })).value).toBe('b');
    expect((await pick({ list: ['a', 'b', 'c'], index: -1 })).value).toBe('c');
  });
  it('returns fallback when out of range', async () => {
    expect(await pick({ list: ['a'], index: 5, fallback: 'none' })).toEqual({
      value: 'none',
      found: false,
    });
  });
});

describe('csv_parse', () => {
  it('parses with header into objects', async () => {
    const r = await csv({ csv: 'name,age\nAda,36\nBob,40' });
    expect(r.headers).toEqual(['name', 'age']);
    expect(r.rows).toEqual([
      { name: 'Ada', age: '36' },
      { name: 'Bob', age: '40' },
    ]);
    expect(r.count).toBe(2);
  });
  it('handles quoted fields with commas and escaped quotes', async () => {
    const r = await csv({ csv: 'a,b\n"x,y","he said ""hi"""' });
    expect(r.rows).toEqual([{ a: 'x,y', b: 'he said "hi"' }]);
  });
  it('supports headerless mode and custom delimiter', async () => {
    const r = await csv({ csv: '1;2;3\n4;5;6', delimiter: ';', hasHeader: false });
    expect(r.rows).toEqual([
      ['1', '2', '3'],
      ['4', '5', '6'],
    ]);
  });
  it('empty input yields no rows', async () => {
    expect(await csv({ csv: '' })).toEqual({ headers: [], rows: [], count: 0 });
  });
});
