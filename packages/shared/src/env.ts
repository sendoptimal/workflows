/**
 * Boot-time environment validation, shared by the API and worker so the list
 * of required variables (and the production-vs-dev policy) lives in ONE place
 * instead of drifting between two ad-hoc `process.env.X ?? default` reads.
 *
 * Policy:
 *  - In production a missing critical var is FATAL: the service throws at boot
 *    and the orchestrator restarts/halts it, instead of silently degrading
 *    (e.g. the API accepting 202s while dropping every run because Redis was
 *    never configured).
 *  - Outside production the missing vars are returned to the caller to log as a
 *    warning, so local/CI runs without Redis/KEK still work.
 */
import { NcbError } from './index.js';

/** A `process.env`-shaped map. Declared locally so this stays isomorphic. */
export type EnvLike = Record<string, string | undefined>;

/** Reads the ambient environment without depending on Node's `process` type. */
function ambientEnv(): EnvLike {
  return (globalThis as { process?: { env?: EnvLike } }).process?.env ?? {};
}

export interface EnvRequirement {
  /** The environment variable name. */
  name: string;
  /** Human-readable purpose, surfaced in the failure message. */
  description: string;
}

/** True when running under `NODE_ENV=production`. */
export function isProduction(nodeEnv: string | undefined = ambientEnv().NODE_ENV): boolean {
  return nodeEnv === 'production';
}

/** Names+descriptions of any requirement whose env var is unset or blank. */
export function missingEnv(
  required: readonly EnvRequirement[],
  env: EnvLike = ambientEnv(),
): string[] {
  return required
    .filter((r) => {
      const v = env[r.name];
      return v === undefined || v.trim() === '';
    })
    .map((r) => `${r.name} — ${r.description}`);
}

/**
 * Validate required env at boot. Throws in production if anything is missing
 * (listing ALL missing vars at once); otherwise returns the missing list so the
 * caller can warn. `production` is injected so tests can exercise both paths.
 */
export function assertRequiredEnv(
  required: readonly EnvRequirement[],
  opts: { service: string; production?: boolean; env?: EnvLike },
): string[] {
  const missing = missingEnv(required, opts.env);
  const production = opts.production ?? isProduction(opts.env?.NODE_ENV);
  if (missing.length > 0 && production) {
    throw new NcbError(
      `[${opts.service}] missing required environment in production:\n  - ${missing.join('\n  - ')}`,
      'ENV_VALIDATION_FAILED',
    );
  }
  return missing;
}

/**
 * Critical environment for each service. Single-sourced so the API and worker
 * cannot disagree on what "configured" means.
 */
export const API_REQUIRED_ENV: readonly EnvRequirement[] = [
  { name: 'DATABASE_URL', description: 'Postgres connection string' },
  {
    name: 'REDIS_URL',
    description: 'Redis URL — without it every run enqueue is silently dropped',
  },
  {
    name: 'NCB_KEK',
    description:
      'base64 key-encryption key; an ephemeral fallback makes stored credentials undecryptable after restart',
  },
];

export const WORKER_REQUIRED_ENV: readonly EnvRequirement[] = [
  { name: 'DATABASE_URL', description: 'Postgres connection string' },
  { name: 'REDIS_URL', description: 'Redis URL — the worker cannot consume any queue without it' },
  {
    name: 'NCB_KEK',
    description: 'base64 key-encryption key needed to decrypt connection credentials',
  },
];
