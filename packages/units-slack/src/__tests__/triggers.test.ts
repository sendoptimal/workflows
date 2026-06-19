import { describe, it, expect } from 'vitest';
import type { SafeFetchResponse } from '@ncb/sdk';
import { newMessageInChannel, newChannel, slackTriggers } from '../triggers.js';
import { slackUnits } from '../units.js';

function jsonRes(body: unknown): SafeFetchResponse {
  const text = JSON.stringify(body);
  return {
    status: 200,
    headers: {},
    text: () => Promise.resolve(text),
    json: <T>() => Promise.resolve(JSON.parse(text) as T),
    bytes: () => Promise.resolve(new TextEncoder().encode(text)),
  };
}

const conn = { kind: 'apikey', fields: { botToken: 'xoxb-test' } };

/** Build a PollContext double; responder picks a body by URL. */
function pollCtx(
  cursor: string | null,
  nodeInputs: Record<string, unknown>,
  responder: (url: string) => unknown,
) {
  const calls: string[] = [];
  const fetch = (url: string) => {
    calls.push(url);
    return Promise.resolve(jsonRes(responder(url)));
  };
  return { ctx: { connection: conn, cursor, nodeInputs, fetch } as never, calls };
}

describe('new_message_in_channel polling', () => {
  if (newMessageInChannel.type !== 'polling') throw new Error('expected polling');
  const trigger = newMessageInChannel;

  it('baselines on the first poll and emits nothing', async () => {
    const { ctx } = pollCtx(null, { channel: 'C1' }, () => ({
      ok: true,
      messages: [{ ts: '200.0' }],
    }));
    const res = await trigger.poll(ctx);
    expect(res.items).toEqual([]);
    expect(res.nextCursor).toBe('200.0');
  });

  it('emits messages newer than the cursor, oldest-first', async () => {
    const { ctx } = pollCtx('100', { channel: 'C1' }, () => ({
      ok: true,
      messages: [
        { ts: '150.0', text: 'newer' },
        { ts: '120.0', text: 'older' },
      ],
    }));
    const res = await trigger.poll(ctx);
    expect(res.items.map((m) => (m as { ts: string }).ts)).toEqual(['120.0', '150.0']);
    expect((res.items[0] as { channel: string }).channel).toBe('C1');
    expect(res.nextCursor).toBe('150');
  });

  it('derives a channel-scoped dedupe key', () => {
    expect(trigger.dedupeKey({ channel: 'C1', ts: '120.0' })).toBe('C1:120.0');
  });
});

describe('new_channel polling', () => {
  if (newChannel.type !== 'polling') throw new Error('expected polling');
  const trigger = newChannel;

  it('baselines then emits channels created after the cursor', async () => {
    const channels = [
      { id: 'C1', name: 'a', created: 100 },
      { id: 'C2', name: 'b', created: 200 },
    ];
    const base = await trigger.poll(pollCtx(null, {}, () => ({ ok: true, channels })).ctx);
    expect(base.items).toEqual([]);
    expect(base.nextCursor).toBe('200');

    const next = await trigger.poll(pollCtx('100', {}, () => ({ ok: true, channels })).ctx);
    expect(next.items.map((c) => (c as { id: string }).id)).toEqual(['C2']);
    expect(trigger.dedupeKey({ id: 'C2' })).toBe('C2');
  });
});

describe('Slack pack registry', () => {
  it('registers 2 polling triggers', () => {
    expect(slackTriggers).toHaveLength(2);
    for (const t of slackTriggers) expect(t.type).toBe('polling');
  });

  it('exposes the expanded action/search set with unique keys', () => {
    const keys = slackUnits.map((u) => u.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(
      expect.arrayContaining([
        'delete_message',
        'schedule_message',
        'cancel_scheduled_message',
        'create_channel',
        'invite_to_channel',
        'remove_from_channel',
        'archive_conversation',
        'set_channel_topic',
        'find_user_by_email',
        'find_channel',
        'get_conversation',
        'get_permalink',
        'get_message',
        'get_thread_replies',
      ]),
    );
  });
});
