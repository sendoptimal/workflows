/**
 * Shared types, errors, schemas used across apps and packages.
 * Keep tiny; package-specific types live in their own package.
 */

export const FLOW_STATUSES = ['draft', 'active', 'paused', 'error'] as const;
export type FlowStatus = (typeof FLOW_STATUSES)[number];

export const ENVIRONMENTS = ['test', 'live'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const ORG_ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export const PROJECT_ROLES = ['admin', 'editor', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/**
 * Returns true iff `actual` satisfies the `min` project role requirement.
 * Hierarchy (most → least privileged): admin > editor > viewer.
 */
export function hasProjectRole(actual: ProjectRole, min: ProjectRole): boolean {
  return PROJECT_ROLES.indexOf(actual) <= PROJECT_ROLES.indexOf(min);
}

export class NcbError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode = 500,
    public override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'NcbError';
  }
}

export {
  type EnvRequirement,
  isProduction,
  missingEnv,
  assertRequiredEnv,
  API_REQUIRED_ENV,
  WORKER_REQUIRED_ENV,
} from './env.js';
