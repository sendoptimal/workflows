import type { FlowNode, UnitResolver, ExecutableUnit } from '@ncb/engine';
import type { UnitRegistry } from '../registry/registry.js';

/**
 * Adapts our `UnitRegistry` (worker-local) into the engine's `UnitResolver`
 * contract. Keeps the engine free of any knowledge of how packs are
 * discovered or loaded.
 */
export function registryResolver(registry: UnitRegistry): UnitResolver {
  return {
    resolve(node: FlowNode): ExecutableUnit {
      const u = registry.getUnit(node.packKey, node.packVersion, node.unitKey, node.unitVersion);
      return {
        packKey: u.packKey,
        packVersion: u.packVersion,
        unitKey: u.unitKey,
        unitVersion: u.unitVersion,
        inputs: u.inputs,
        outputs: u.outputs,
        run: u.run,
        ...(u.retry ? { retry: u.retry } : {}),
        ...(u.replayMode ? { replayMode: u.replayMode } : {}),
      };
    },
  };
}
