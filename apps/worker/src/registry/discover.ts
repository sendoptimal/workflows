import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isUnitPackDefinition, type UnitPackDefinition } from '@ncb/sdk';

const PACK_KEYWORD = 'ncb-unit-pack';

export interface DiscoveredPack {
  /** Absolute path to the pack's package.json. */
  packageJsonPath: string;
  packageName: string;
  packageVersion: string;
  pack: UnitPackDefinition;
}

export interface Discoverer {
  discover(): Promise<DiscoveredPack[]>;
}

interface PackageManifest {
  name?: string;
  version?: string;
  keywords?: string[];
  main?: string;
  module?: string;
  exports?: unknown;
}

async function readJson(path: string): Promise<PackageManifest | null> {
  try {
    const raw = await readFile(path, 'utf8');
    return JSON.parse(raw) as PackageManifest;
  } catch {
    return null;
  }
}

/**
 * Workspace-scan discoverer. Walks every subdir of the configured workspace
 * roots (typically `packages/*` + `apps/*`) and keeps packages whose
 * `package.json#keywords` contains `ncb-unit-pack`.
 *
 * Designed for MVP. A `nodeModulesScanner` drop-in can replace this later
 * without touching the registry — see `discover.ts` docstring.
 */
export class WorkspaceDiscoverer implements Discoverer {
  constructor(
    /** Absolute paths whose immediate children are candidate package directories. */
    private readonly roots: readonly string[],
  ) {}

  async discover(): Promise<DiscoveredPack[]> {
    const found: DiscoveredPack[] = [];
    for (const root of this.roots) {
      let entries: string[];
      try {
        entries = await readdir(root);
      } catch {
        continue;
      }
      for (const entry of entries) {
        const pkgDir = join(root, entry);
        const pkgJsonPath = join(pkgDir, 'package.json');
        const manifest = await readJson(pkgJsonPath);
        if (!manifest?.keywords?.includes(PACK_KEYWORD)) continue;
        if (!manifest.name || !manifest.version) continue;
        const importTarget = resolveImportTarget(pkgDir, manifest);
        if (!importTarget) continue;
        // Isolate each pack's import: a single pack that throws at module-eval
        // time (bad top-level code, missing native dep) must NOT abort discovery
        // and crash-loop the whole worker — skip it loudly and keep the rest.
        try {
          const mod: unknown = await import(pathToFileURL(importTarget).href);
          const pack = extractPack(mod);
          if (!pack) continue;
          found.push({
            packageJsonPath: pkgJsonPath,
            packageName: manifest.name,
            packageVersion: manifest.version,
            pack,
          });
        } catch (err) {
          console.error(
            `[worker:registry] failed to load pack "${manifest.name}" from ${importTarget} — skipping`,
            err,
          );
        }
      }
    }
    return found;
  }
}

function resolveImportTarget(pkgDir: string, manifest: PackageManifest): string | null {
  // Prefer the resolved built JS so workers don't depend on a TS loader at runtime.
  // We accept `exports['.']` (string or { import } form), then `module`, then `main`.
  const fromExports = pickFromExports(manifest.exports);
  const rel = fromExports ?? manifest.module ?? manifest.main;
  return rel ? resolve(pkgDir, rel) : null;
}

function pickFromExports(exp: unknown): string | null {
  if (!exp || typeof exp !== 'object') return null;
  const root = (exp as Record<string, unknown>)['.'];
  if (typeof root === 'string') return root;
  if (root && typeof root === 'object') {
    const r = root as Record<string, unknown>;
    const imp = r.import;
    if (typeof imp === 'string') return imp;
    if (imp && typeof imp === 'object') {
      const d = (imp as Record<string, unknown>).default;
      if (typeof d === 'string') return d;
    }
    const d = r.default;
    if (typeof d === 'string') return d;
  }
  return null;
}

function extractPack(mod: unknown): UnitPackDefinition | null {
  if (!mod || typeof mod !== 'object') return null;
  const m = mod as Record<string, unknown>;
  if (isUnitPackDefinition(m.default)) return m.default;
  for (const value of Object.values(m)) {
    if (isUnitPackDefinition(value)) return value;
  }
  return null;
}
