import { UnitDefinitionError } from './errors.js';
import {
  VERSIONED_UNIT_BRAND,
  type UnitCategory,
  type VersionedUnitDefinition,
  type VersionImpl,
} from './types.js';
import { assertValidKey } from './validate.js';

export interface DefineVersionedUnitInput<C = undefined> {
  key: string;
  displayName: string;
  description?: string;
  category: UnitCategory;
  defaultVersion: number;
  versions: Record<number, VersionImpl<C>>;
}

export function defineVersionedUnit<C = undefined>(
  def: DefineVersionedUnitInput<C>,
): VersionedUnitDefinition<C> {
  assertValidKey('unit', def.key);
  const keys = Object.keys(def.versions).map(Number);
  if (keys.length === 0) {
    throw new UnitDefinitionError('versions map must be non-empty');
  }
  for (const k of keys) {
    if (!Number.isInteger(k) || k < 1) {
      throw new UnitDefinitionError(`version ${String(k)} must be a positive integer`);
    }
  }
  if (!keys.includes(def.defaultVersion)) {
    throw new UnitDefinitionError(
      `defaultVersion ${String(def.defaultVersion)} not in versions map`,
    );
  }
  return {
    [VERSIONED_UNIT_BRAND]: true,
    key: def.key,
    displayName: def.displayName,
    ...(def.description ? { description: def.description } : {}),
    category: def.category,
    defaultVersion: def.defaultVersion,
    versions: def.versions,
  };
}
