import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceDiscoverer } from '../registry/discover.js';
import { UnitRegistry, UnitRegistryError } from '../registry/registry.js';
import { bootRegistry } from '../registry/boot.js';

/**
 * Build a fixture workspace containing one keyword-tagged package whose
 * default export is a brand-marked pack literal. Avoids depending on zod
 * resolution from /tmp by using SDK-exported brand symbols directly.
 */
async function makeFixtureWorkspace(opts: {
  packKey: string;
  packVersion: string;
  unitKeys: string[];
}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ncb-registry-'));
  const packagesRoot = join(root, 'packages');
  const pkgDir = join(packagesRoot, `unit-${opts.packKey}`);
  await mkdir(pkgDir, { recursive: true });

  await writeFile(
    join(pkgDir, 'package.json'),
    JSON.stringify({
      name: `@ncb-test/unit-${opts.packKey}`,
      version: '0.0.1',
      type: 'module',
      main: './index.mjs',
      keywords: ['ncb-unit-pack'],
    }),
  );

  const sdkUrl = new URL('../../../../packages/sdk/dist/index.js', import.meta.url).href;
  const indexJs = `
import { PACK_BRAND, UNIT_BRAND } from '${sdkUrl}';
const stubSchema = { _stub: true };
const mkUnit = (key) => ({
  [UNIT_BRAND]: true,
  key,
  displayName: key,
  category: 'utility',
  version: 1,
  defaultVersion: 1,
  inputs: stubSchema,
  outputs: stubSchema,
  run: async () => ({}),
});
export default {
  [PACK_BRAND]: true,
  key: '${opts.packKey}',
  displayName: '${opts.packKey}',
  version: '${opts.packVersion}',
  units: [${opts.unitKeys.map((k) => `mkUnit('${k}')`).join(', ')}],
};
`;
  await writeFile(join(pkgDir, 'index.mjs'), indexJs);
  return packagesRoot;
}

describe('WorkspaceDiscoverer', () => {
  it('finds packages with the ncb-unit-pack keyword and loads their default export', async () => {
    const root = await makeFixtureWorkspace({
      packKey: 'fix',
      packVersion: '0.1.0',
      unitKeys: ['a', 'b'],
    });
    const found = await new WorkspaceDiscoverer([root]).discover();
    expect(found).toHaveLength(1);
    expect(found[0]!.pack.key).toBe('fix');
    expect(found[0]!.pack.units).toHaveLength(2);
  });

  it('ignores packages without the keyword', async () => {
    const root = await makeFixtureWorkspace({
      packKey: 'fix2',
      packVersion: '0.1.0',
      unitKeys: ['a'],
    });
    const sibling = join(root, 'plain');
    await mkdir(sibling, { recursive: true });
    await writeFile(
      join(sibling, 'package.json'),
      JSON.stringify({ name: 'plain', version: '0.0.0' }),
    );
    const found = await new WorkspaceDiscoverer([root]).discover();
    expect(found).toHaveLength(1);
    expect(found[0]!.pack.key).toBe('fix2');
  });
});

describe('UnitRegistry', () => {
  it('looks up a unit by (packKey, packVersion, unitKey)', async () => {
    const root = await makeFixtureWorkspace({
      packKey: 'r1',
      packVersion: '0.1.0',
      unitKeys: ['ping'],
    });
    const reg = UnitRegistry.fromDiscovered(await new WorkspaceDiscoverer([root]).discover());
    const u = reg.getUnit('r1', '0.1.0', 'ping');
    expect(u.unitKey).toBe('ping');
    expect(u.unitVersion).toBe(1);
  });

  it('throws on unknown pack / version / unit', async () => {
    const root = await makeFixtureWorkspace({
      packKey: 'r2',
      packVersion: '0.1.0',
      unitKeys: ['ping'],
    });
    const reg = UnitRegistry.fromDiscovered(await new WorkspaceDiscoverer([root]).discover());
    expect(() => reg.getUnit('nope', '0.1.0', 'ping')).toThrow(UnitRegistryError);
    expect(() => reg.getUnit('r2', '9.9.9', 'ping')).toThrow(UnitRegistryError);
    expect(() => reg.getUnit('r2', '0.1.0', 'nope')).toThrow(UnitRegistryError);
  });

  it('rejects duplicate (packKey, packVersion) registrations', async () => {
    const root = await makeFixtureWorkspace({
      packKey: 'r3',
      packVersion: '0.1.0',
      unitKeys: ['a'],
    });
    const reg = new UnitRegistry();
    const [first] = await new WorkspaceDiscoverer([root]).discover();
    reg.register(first!.pack, first!.packageName);
    expect(() => reg.register(first!.pack, first!.packageName)).toThrow(UnitRegistryError);
  });
});

describe('bootRegistry against the real workspace', () => {
  it('discovers @ncb/units-utils with its units', async () => {
    const { registry, discovered } = await bootRegistry();
    const utils = discovered.find((d) => d.packageName === '@ncb/units-utils');
    expect(utils, 'expected @ncb/units-utils to be discovered').toBeDefined();
    const units = registry.listUnits().filter((u) => u.packKey === 'utils');
    expect(units.map((u) => u.unitKey).sort()).toEqual([
      'base64_decode',
      'base64_encode',
      'csv_parse',
      'hash',
      'lookup_table',
      'pick_from_list',
      'string',
      'uuid',
    ]);
  });
});
