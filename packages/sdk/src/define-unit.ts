import type { z } from 'zod';
import type { RunContext } from './ctx/types.js';
import {
  UNIT_BRAND,
  type UnitAuthRef,
  type UnitCategory,
  type UnitDefinition,
  type ReplayMode,
  type LoadOptionsFn,
  type UnitRetryPolicy,
} from './types.js';
import { assertValidKey, assertValidVersion } from './validate.js';

export interface DefineUnitInput<I extends z.ZodTypeAny, O extends z.ZodTypeAny, C = undefined> {
  key: string;
  displayName: string;
  description?: string;
  /** Relative path (e.g. '/icons/gmail.svg') or absolute URL to an icon image. */
  iconUrl?: string;
  category: UnitCategory;
  version: number | readonly number[];
  defaultVersion?: number;
  inputs: I;
  outputs: O;
  auth?: UnitAuthRef;
  replayMode?: ReplayMode;
  /** Default retry policy for this unit's step (flow author can override per node). */
  retry?: UnitRetryPolicy;
  /** Per-field dynamic dropdown loaders, keyed by top-level input field name. */
  loadOptions?: Record<string, LoadOptionsFn<C>>;
  run: (ctx: RunContext<z.infer<I>, C>) => Promise<z.infer<O>>;
}

export function defineUnit<I extends z.ZodTypeAny, O extends z.ZodTypeAny, C = undefined>(
  def: DefineUnitInput<I, O, C>,
): UnitDefinition<I, O, C> {
  assertValidKey('unit', def.key);
  const { resolvedDefault } = assertValidVersion(def.version, def.defaultVersion);
  return {
    [UNIT_BRAND]: true,
    key: def.key,
    displayName: def.displayName,
    ...(def.description ? { description: def.description } : {}),
    ...(def.iconUrl ? { iconUrl: def.iconUrl } : {}),
    category: def.category,
    version: def.version,
    defaultVersion: resolvedDefault,
    inputs: def.inputs,
    outputs: def.outputs,
    ...(def.auth ? { auth: def.auth } : {}),
    ...(def.replayMode ? { replayMode: def.replayMode } : {}),
    ...(def.retry ? { retry: def.retry } : {}),
    ...(def.loadOptions ? { loadOptions: def.loadOptions } : {}),
    run: def.run,
  };
}
