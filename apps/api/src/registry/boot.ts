import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceDiscoverer, type DiscoveredPack } from './discover.js';
import { UnitRegistry } from './registry.js';

export function defaultWorkspaceRoots(): string[] {
  const fromEnv = process.env.NCB_WORKSPACE_ROOT;
  const repoRoot =
    fromEnv ?? resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
  return [resolve(repoRoot, 'packages'), resolve(repoRoot, 'apps')];
}

export interface BootRegistryResult {
  registry: UnitRegistry;
  discovered: DiscoveredPack[];
}

export async function bootRegistry(
  roots: readonly string[] = defaultWorkspaceRoots(),
): Promise<BootRegistryResult> {
  const discoverer = new WorkspaceDiscoverer(roots);
  const discovered = await discoverer.discover();
  const registry = UnitRegistry.fromDiscovered(discovered);
  return { registry, discovered };
}
