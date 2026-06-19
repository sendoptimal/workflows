import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceDiscoverer, type DiscoveredPack } from './discover.js';
import { UnitRegistry } from './registry.js';

/**
 * Locate the monorepo root. In dev this is the dir holding `pnpm-workspace.yaml`,
 * in prod (compiled image) we assume the worker is invoked with cwd at the repo
 * root or via an env override.
 */
export function defaultWorkspaceRoots(): string[] {
  const fromEnv = process.env.NCB_WORKSPACE_ROOT;
  const repoRoot =
    fromEnv ??
    // dist/registry/boot.js → repo root is 4 levels up.
    resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
  return [resolve(repoRoot, 'packages'), resolve(repoRoot, 'apps')];
}

export interface BootRegistryResult {
  registry: UnitRegistry;
  discovered: DiscoveredPack[];
}

export async function bootRegistry(
  roots: readonly string[] = defaultWorkspaceRoots(),
  opts: { allowEmpty?: boolean } = {},
): Promise<BootRegistryResult> {
  const discoverer = new WorkspaceDiscoverer(roots);
  const discovered = await discoverer.discover();
  // Fail fast on an empty registry: a wrong NCB_WORKSPACE_ROOT (common in
  // containers) makes discovery silently return [], which would boot "successfully"
  // and then fail EVERY run at unit resolution. A loud boot error is far better
  // than a fleet that's up but can't execute anything.
  if (discovered.length === 0 && !opts.allowEmpty) {
    throw new Error(
      `[worker:registry] discovered 0 unit packs under roots [${roots.join(', ')}]. ` +
        `Check NCB_WORKSPACE_ROOT and that packs are built. Set allowEmpty to bypass.`,
    );
  }
  console.warn(
    `[worker:registry] discovered ${String(discovered.length)} pack(s) under [${roots.join(', ')}]`,
  );
  const registry = UnitRegistry.fromDiscovered(discovered);
  return { registry, discovered };
}
