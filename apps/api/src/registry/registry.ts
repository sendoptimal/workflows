import {
  isUnitDefinition,
  isVersionedUnitDefinition,
  type AnyUnitDefinition,
  type AuthSchemeDefinition,
  type LoadOptionsFn,
  type OAuth2ProviderDefinition,
  type TriggerDefinition,
  type UnitDefinition,
  type UnitPackDefinition,
  type VersionImpl,
  type VersionedUnitDefinition,
} from '@ncb/sdk';
import type { DiscoveredPack } from './discover.js';

export class UnitRegistryError extends Error {
  public override readonly name = 'UnitRegistryError';
}

export interface ResolvedUnit {
  packKey: string;
  packVersion: string;
  unitKey: string;
  unitVersion: number;
  inputs: AnyUnitDefinition extends UnitDefinition
    ? UnitDefinition['inputs']
    : VersionImpl['inputs'];
  outputs: AnyUnitDefinition extends UnitDefinition
    ? UnitDefinition['outputs']
    : VersionImpl['outputs'];
  run: (ctx: unknown) => Promise<unknown>;
  /** Per-field dynamic dropdown loaders (keyed by input field name), if any. */
  loadOptions?: Record<string, LoadOptionsFn>;
  /** Unit-declared default retry policy for its step (flow author can override). */
  retry?: { maxAttempts: number; backoffMs?: number };
  source: AnyUnitDefinition;
}

interface PackEntry {
  pack: UnitPackDefinition;
  packageName: string;
}

export class UnitRegistry {
  private readonly packs = new Map<string, Map<string, PackEntry>>();

  static fromDiscovered(packs: readonly DiscoveredPack[]): UnitRegistry {
    const registry = new UnitRegistry();
    for (const d of packs) registry.register(d.pack, d.packageName);
    return registry;
  }

  register(pack: UnitPackDefinition, packageName: string): void {
    let versions = this.packs.get(pack.key);
    if (!versions) {
      versions = new Map();
      this.packs.set(pack.key, versions);
    }
    if (versions.has(pack.version)) {
      const existing = versions.get(pack.version)!;
      throw new UnitRegistryError(
        `pack "${pack.key}@${pack.version}" already registered from "${existing.packageName}"; cannot register from "${packageName}"`,
      );
    }
    versions.set(pack.version, { pack, packageName });
  }

  listPacks(): { key: string; version: string; displayName: string; packageName: string }[] {
    const out: { key: string; version: string; displayName: string; packageName: string }[] = [];
    for (const versions of this.packs.values()) {
      for (const entry of versions.values()) {
        out.push({
          key: entry.pack.key,
          version: entry.pack.version,
          displayName: entry.pack.displayName,
          packageName: entry.packageName,
        });
      }
    }
    return out;
  }

  /** Full metadata for catalog UIs. */
  listUnitsDetailed(): UnitMetadata[] {
    const out: UnitMetadata[] = [];
    for (const versions of this.packs.values()) {
      for (const entry of versions.values()) {
        for (const u of entry.pack.units) {
          out.push({
            packKey: entry.pack.key,
            packVersion: entry.pack.version,
            packDisplayName: entry.pack.displayName,
            unitKey: u.key,
            displayName: u.displayName,
            description: u.description,
            category: u.category,
            defaultVersion: defaultVersionOf(u),
            iconUrl: u.iconUrl ?? entry.pack.iconUrl,
          });
        }
        // Include triggers in the catalog as category='trigger'
        if (entry.pack.triggers) {
          for (const t of entry.pack.triggers) {
            out.push({
              packKey: entry.pack.key,
              packVersion: entry.pack.version,
              packDisplayName: entry.pack.displayName,
              unitKey: t.key,
              displayName: t.displayName,
              description: t.description,
              category: 'trigger',
              defaultVersion: 1,
              iconUrl: t.iconUrl ?? entry.pack.iconUrl,
            });
          }
        }
      }
    }
    return out;
  }

  getUnit(
    packKey: string,
    packVersion: string,
    unitKey: string,
    unitVersion?: number,
  ): ResolvedUnit {
    const packs = this.packs.get(packKey);
    if (!packs) throw new UnitRegistryError(`pack "${packKey}" not found`);
    const entry = packs.get(packVersion);
    if (!entry) throw new UnitRegistryError(`pack "${packKey}@${packVersion}" not found`);
    const def = entry.pack.units.find((u) => u.key === unitKey);
    if (!def)
      throw new UnitRegistryError(
        `unit "${unitKey}" not found in pack "${packKey}@${packVersion}"`,
      );

    if (isVersionedUnitDefinition(def)) {
      return resolveVersioned(entry.pack, def, unitVersion);
    }
    if (isUnitDefinition(def)) {
      return resolveSingle(entry.pack, def, unitVersion);
    }
    throw new UnitRegistryError(`unit "${unitKey}" has an unknown shape`);
  }

  /** Look up a trigger by key within a specific pack version. */
  getTrigger(packKey: string, packVersion: string, triggerKey: string): TriggerDefinition | null {
    const packs = this.packs.get(packKey);
    if (!packs) return null;
    const entry = packs.get(packVersion);
    if (!entry) return null;
    return entry.pack.triggers?.find((t) => t.key === triggerKey) ?? null;
  }

  /**
   * Get the latest (highest semver) entry registered for a packKey, falling
   * back to lexicographic max if versions aren't true semver. Used by the
   * connections layer where the caller doesn't pin a pack version.
   */
  getLatestPack(packKey: string): UnitPackDefinition | null {
    const versions = this.packs.get(packKey);
    if (!versions || versions.size === 0) return null;
    const sorted = [...versions.keys()].sort();
    const last = sorted[sorted.length - 1]!;
    return versions.get(last)?.pack ?? null;
  }

  /** Auth schemes (non-OAuth) declared by the latest version of a pack. */
  listAuthSchemes(packKey: string): readonly AuthSchemeDefinition[] {
    return this.getLatestPack(packKey)?.authSchemes ?? [];
  }

  /** OAuth2 providers declared by the latest version of a pack. */
  listOAuthProviders(packKey: string): readonly OAuth2ProviderDefinition[] {
    return this.getLatestPack(packKey)?.oauthProviders ?? [];
  }

  /** Single auth scheme lookup; returns null if missing. */
  getAuthScheme(packKey: string, schemeKey: string): AuthSchemeDefinition | null {
    const schemes = this.listAuthSchemes(packKey);
    return schemes.find((s) => s.key === schemeKey) ?? null;
  }
}

export interface UnitMetadata {
  packKey: string;
  packVersion: string;
  packDisplayName: string;
  unitKey: string;
  displayName: string;
  description?: string;
  category: string;
  defaultVersion: number;
  /** Unit icon (falls back to the pack icon). */
  iconUrl?: string;
}

function defaultVersionOf(u: AnyUnitDefinition): number {
  if (isVersionedUnitDefinition(u)) return u.defaultVersion;
  if (u.defaultVersion !== undefined) return u.defaultVersion;
  const v = u.version;
  if (typeof v === 'number') return v;
  return v[v.length - 1]!;
}

function resolveSingle(
  pack: UnitPackDefinition,
  def: UnitDefinition,
  requested: number | undefined,
): ResolvedUnit {
  const supported = Array.isArray(def.version) ? def.version : [def.version];
  const target = requested ?? defaultVersionOf(def);
  if (!supported.includes(target)) {
    throw new UnitRegistryError(
      `unit "${def.key}" v${String(target)} not supported (have ${supported.join(',')})`,
    );
  }
  return {
    packKey: pack.key,
    packVersion: pack.version,
    unitKey: def.key,
    unitVersion: target,
    inputs: def.inputs,
    outputs: def.outputs,
    run: def.run as (ctx: unknown) => Promise<unknown>,
    ...(def.loadOptions ? { loadOptions: def.loadOptions as Record<string, LoadOptionsFn> } : {}),
    ...(def.retry ? { retry: def.retry } : {}),
    source: def,
  };
}

function resolveVersioned(
  pack: UnitPackDefinition,
  def: VersionedUnitDefinition,
  requested: number | undefined,
): ResolvedUnit {
  const target = requested ?? def.defaultVersion;
  const impl = def.versions[target];
  if (!impl) {
    throw new UnitRegistryError(
      `unit "${def.key}" v${String(target)} not in versioned definition (have ${Object.keys(def.versions).join(',')})`,
    );
  }
  return {
    packKey: pack.key,
    packVersion: pack.version,
    unitKey: def.key,
    unitVersion: target,
    inputs: impl.inputs,
    outputs: impl.outputs,
    run: impl.run as (ctx: unknown) => Promise<unknown>,
    ...(impl.loadOptions ? { loadOptions: impl.loadOptions as Record<string, LoadOptionsFn> } : {}),
    ...(impl.retry ? { retry: impl.retry } : {}),
    source: def,
  };
}
