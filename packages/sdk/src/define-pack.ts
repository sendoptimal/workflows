import { UnitDefinitionError } from './errors.js';
import {
  PACK_BRAND,
  isUnitDefinition,
  isVersionedUnitDefinition,
  isTriggerDefinition,
  type AnyUnitDefinition,
  type TriggerDefinition,
  type UnitPackDefinition,
} from './types.js';
import { isOAuth2ProviderDefinition, type OAuth2ProviderDefinition } from './oauth.js';
import { isAuthSchemeDefinition, type AuthSchemeDefinition } from './auth-scheme.js';
import { assertValidKey, assertValidSemver } from './validate.js';

export interface DefineUnitPackInput {
  key: string;
  displayName: string;
  version: string;
  /** Relative path or absolute URL to the pack's logo/icon. */
  iconUrl?: string;
  units: readonly AnyUnitDefinition[];
  triggers?: readonly TriggerDefinition[];
  oauthProviders?: readonly OAuth2ProviderDefinition[];
  authSchemes?: readonly AuthSchemeDefinition[];
}

export function defineUnitPack(def: DefineUnitPackInput): UnitPackDefinition {
  assertValidKey('pack', def.key);
  assertValidSemver(def.version);

  const unitKeys = new Set<string>();
  for (const u of def.units) {
    if (!isUnitDefinition(u) && !isVersionedUnitDefinition(u)) {
      throw new UnitDefinitionError(`pack "${def.key}" contains a non-unit entry`);
    }
    if (unitKeys.has(u.key)) {
      throw new UnitDefinitionError(`duplicate unit key "${u.key}" in pack "${def.key}"`);
    }
    unitKeys.add(u.key);
  }
  const triggerKeys = new Set<string>();
  for (const t of def.triggers ?? []) {
    if (!isTriggerDefinition(t)) {
      throw new UnitDefinitionError(`pack "${def.key}" contains a non-trigger entry`);
    }
    if (triggerKeys.has(t.key)) {
      throw new UnitDefinitionError(`duplicate trigger key "${t.key}" in pack "${def.key}"`);
    }
    triggerKeys.add(t.key);
  }
  const oauthKeys = new Set<string>();
  for (const p of def.oauthProviders ?? []) {
    if (!isOAuth2ProviderDefinition(p)) {
      throw new UnitDefinitionError(`pack "${def.key}" contains a non-OAuth2 provider entry`);
    }
    if (oauthKeys.has(p.key)) {
      throw new UnitDefinitionError(
        `duplicate OAuth2 provider key "${p.key}" in pack "${def.key}"`,
      );
    }
    oauthKeys.add(p.key);
  }
  const authSchemeKeys = new Set<string>();
  for (const a of def.authSchemes ?? []) {
    if (!isAuthSchemeDefinition(a)) {
      throw new UnitDefinitionError(`pack "${def.key}" contains a non-auth-scheme entry`);
    }
    if (authSchemeKeys.has(a.key) || oauthKeys.has(a.key)) {
      throw new UnitDefinitionError(`duplicate auth key "${a.key}" in pack "${def.key}"`);
    }
    authSchemeKeys.add(a.key);
  }

  return {
    [PACK_BRAND]: true,
    key: def.key,
    displayName: def.displayName,
    version: def.version,
    ...(def.iconUrl ? { iconUrl: def.iconUrl } : {}),
    units: def.units,
    ...(def.triggers ? { triggers: def.triggers } : {}),
    ...(def.oauthProviders ? { oauthProviders: def.oauthProviders } : {}),
    ...(def.authSchemes ? { authSchemes: def.authSchemes } : {}),
  };
}
