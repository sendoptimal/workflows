const KEY_RE = /^[a-z][a-z0-9_]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

import { UnitDefinitionError } from './errors.js';

export function assertValidKey(kind: string, key: string): void {
  if (!KEY_RE.test(key)) {
    throw new UnitDefinitionError(`${kind} key "${key}" must match ${String(KEY_RE)}`);
  }
}

export function assertValidSemver(version: string): void {
  if (!SEMVER_RE.test(version)) {
    throw new UnitDefinitionError(`version "${version}" is not valid semver`);
  }
}

export function assertValidVersion(
  version: number | readonly number[],
  defaultVersion: number | undefined,
): { resolvedDefault: number; versions: readonly number[] } {
  if (typeof version === 'number') {
    if (!Number.isInteger(version) || version < 1) {
      throw new UnitDefinitionError(`version ${String(version)} must be a positive integer`);
    }
    return { resolvedDefault: version, versions: [version] };
  }
  if (version.length === 0) {
    throw new UnitDefinitionError('version array must be non-empty');
  }
  const seen = new Set<number>();
  for (const v of version) {
    if (!Number.isInteger(v) || v < 1) {
      throw new UnitDefinitionError(`version ${String(v)} must be a positive integer`);
    }
    if (seen.has(v)) {
      throw new UnitDefinitionError(`duplicate version ${String(v)}`);
    }
    seen.add(v);
  }
  for (let i = 1; i < version.length; i++) {
    if (version[i]! <= version[i - 1]!) {
      throw new UnitDefinitionError('version array must be strictly ascending');
    }
  }
  const resolved = defaultVersion ?? version[version.length - 1]!;
  if (!seen.has(resolved)) {
    throw new UnitDefinitionError(`defaultVersion ${String(resolved)} not in version array`);
  }
  return { resolvedDefault: resolved, versions: [...version] };
}
