/**
 * Engine-injected logger contract. Authors call ctx.logger.*; the engine wires
 * a pino child-logger scoped to (runId, stepId, attempt).
 */
export interface Logger {
  debug: (msg: string, meta?: Record<string, unknown>) => void;
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}
