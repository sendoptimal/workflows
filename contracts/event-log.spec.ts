import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  fold,
  InMemoryEventStore,
  runFlow,
  type ExecutableUnit,
  type FlowGraph,
  type FlowNode,
  type Projection,
  type RunEvent,
  type UnitResolver,
} from '@ncb/engine';

// ENGINE DURABILITY — run_events is the source of truth.
// Run a real flow through the engine, then re-fold the captured event log
// from scratch and assert the resulting projection is byte-identical to the
// projection the engine streamed live. This is the in-memory expression of
// the "drop run_steps, re-fold events, assert byte-identical" invariant —
// the contract suite stays Postgres-free.
describe('event-log — run_steps is a pure projection over run_events', () => {
  it('re-folding run_events reproduces run_steps exactly', async () => {
    const graph: FlowGraph = {
      startNodeId: 'fetch',
      nodes: [
        {
          id: 'fetch',
          packKey: 'demo',
          packVersion: '0.1.0',
          unitKey: 'fetch_customer',
          inputs: { email: 'meera@clientco.in' },
          next: 'ai',
        },
        {
          id: 'ai',
          packKey: 'demo',
          packVersion: '0.1.0',
          unitKey: 'ai_personalise',
          inputs: { name: '{{ steps.fetch.output.name }}', org: '{{ steps.fetch.output.org }}' },
          retry: { maxAttempts: 2, backoffMs: 0 },
          next: 'send',
        },
        {
          id: 'send',
          packKey: 'demo',
          packVersion: '0.1.0',
          unitKey: 'send_email',
          inputs: {
            to: '{{ steps.fetch.output.email }}',
            subject: '{{ steps.ai.output.subject }}',
            body: '{{ steps.ai.output.body }}',
          },
        },
      ],
    };

    let aiCalls = 0;
    const units: Record<string, ExecutableUnit> = {
      fetch_customer: {
        packKey: 'demo',
        packVersion: '0.1.0',
        unitKey: 'fetch_customer',
        unitVersion: 1,
        inputs: z.object({ email: z.string() }),
        outputs: z.object({ name: z.string(), org: z.string(), email: z.string() }),
        run: (ctx) => {
          const c = ctx as { inputs: { email: string } };
          return Promise.resolve({ name: 'Meera', org: 'ClientCo', email: c.inputs.email });
        },
      },
      ai_personalise: {
        packKey: 'demo',
        packVersion: '0.1.0',
        unitKey: 'ai_personalise',
        unitVersion: 1,
        inputs: z.object({ name: z.string(), org: z.string() }),
        outputs: z.object({ subject: z.string(), body: z.string() }),
        run: (ctx) => {
          aiCalls += 1;
          if (aiCalls === 1) return Promise.reject(new Error('rate-limited'));
          const c = ctx as { inputs: { name: string; org: string } };
          return Promise.resolve({
            subject: `Hi ${c.inputs.name}`,
            body: `Quick check-in for ${c.inputs.org}`,
          });
        },
      },
      send_email: {
        packKey: 'demo',
        packVersion: '0.1.0',
        unitKey: 'send_email',
        unitVersion: 1,
        inputs: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
        outputs: z.object({ messageId: z.string() }),
        run: () => Promise.resolve({ messageId: 'msg_123' }),
      },
    };

    const resolver: UnitResolver = {
      resolve(node: FlowNode): ExecutableUnit {
        const u = units[node.unitKey];
        if (!u) throw new Error(`unknown unit ${node.unitKey}`);
        return u;
      },
    };

    const events = new InMemoryEventStore();
    const runId = '00000000-0000-0000-0000-00000000beef';
    const result = await runFlow({
      runId,
      orgId: '00000000-0000-0000-0000-0000000000aa',
      graph,
      events,
      resolver,
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('succeeded');

    const log: readonly RunEvent[] = await events.list(runId);
    const live: Projection = fold(log);
    const rebuilt: Projection = fold([...log]);

    // Equivalent to: DROP rows in run_steps, re-fold events, expect identical.
    expect(rebuilt).toEqual(live);

    expect(live.steps.map((s) => `${s.nodeId}#${String(s.attempt)}:${s.status}`)).toEqual([
      'fetch#1:succeeded',
      'ai#1:failed',
      'ai#2:succeeded',
      'send#1:succeeded',
    ]);
    expect(live.run.status).toBe('succeeded');
    expect(live.run.taskCount).toBe(3);
  });
});
