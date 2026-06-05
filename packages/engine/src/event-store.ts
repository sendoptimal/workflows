import { randomUUID } from 'node:crypto';
import type { AppendableEvent, RunEvent } from './events.js';

/**
 * Pluggable event store. The MVP ships an in-memory implementation used by
 * unit + contract tests. A Prisma-backed implementation lands when the
 * engine is wired to Postgres (writes to `run_events`).
 */
export interface EventStore {
  append(input: AppendableEvent): Promise<RunEvent>;
  list(runId: string): Promise<RunEvent[]>;
}

export class InMemoryEventStore implements EventStore {
  private readonly all: RunEvent[] = [];
  private readonly seqByRun = new Map<string, number>();

  // eslint-disable-next-line @typescript-eslint/require-await
  async append(input: AppendableEvent): Promise<RunEvent> {
    const seq = (this.seqByRun.get(input.runId) ?? 0) + 1;
    this.seqByRun.set(input.runId, seq);
    const ev: RunEvent = {
      ...input,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      seq,
    };
    this.all.push(ev);
    return ev;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async list(runId: string): Promise<RunEvent[]> {
    return this.all.filter((e) => e.runId === runId).sort((a, b) => a.seq - b.seq);
  }

  /** Test helper: snapshot every event across every run, in append order. */
  snapshot(): RunEvent[] {
    return [...this.all];
  }
}
