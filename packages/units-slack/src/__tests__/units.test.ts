import { describe, it, expect } from 'vitest';
import type { SafeFetchResponse } from '@ncb/sdk';
import { messagePayload } from '../slack.js';
import {
  postMessage,
  sendWebhook,
  deleteMessage,
  scheduleMessage,
  findUserByEmail,
} from '../units.js';

/** Build a SafeFetchResponse-shaped object from a JSON or text body. */
function jsonRes(status: number, body: unknown): SafeFetchResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    status,
    headers: {},
    text: () => Promise.resolve(text),
    json: <T>() => Promise.resolve(JSON.parse(text) as T),
    bytes: () => Promise.resolve(new TextEncoder().encode(text)),
  };
}

interface Call {
  url: string;
  body: string;
}

/** Build a run-context double capturing the outgoing request. */
function makeCtx<I>(inputs: I, connection: unknown, responder: (url: string) => SafeFetchResponse) {
  const calls: Call[] = [];
  const fetch = (url: string, opts?: { body?: string | Uint8Array }) => {
    calls.push({ url, body: typeof opts?.body === 'string' ? opts.body : '' });
    return Promise.resolve(responder(url));
  };
  const ctx = { inputs, connection, fetch } as unknown;
  return { ctx, calls };
}

describe('messagePayload', () => {
  it('uses text as the only field when no blocks', () => {
    expect(messagePayload({ text: 'hi' })).toEqual({ text: 'hi' });
  });

  it('keeps blocks and falls back text for notifications', () => {
    const blocks = [{ type: 'section' }];
    expect(messagePayload({ blocks })).toEqual({ blocks, text: ' ' });
    expect(messagePayload({ text: 'fb', blocks })).toEqual({ blocks, text: 'fb' });
  });

  it('is empty when nothing supplied', () => {
    expect(messagePayload({})).toEqual({});
  });
});

describe('post_message (Web API)', () => {
  const conn = { kind: 'apikey', fields: { botToken: 'xoxb-test-token' } };

  it('posts to chat.postMessage and returns channel/ts', async () => {
    const { ctx, calls } = makeCtx({ channel: 'C1', text: 'hello' }, conn, () =>
      jsonRes(200, { ok: true, channel: 'C1', ts: '111.222' }),
    );
    const out = await postMessage.run(ctx as Parameters<typeof postMessage.run>[0]);
    expect(out).toEqual({ ok: true, channel: 'C1', ts: '111.222' });
    expect(calls[0]?.url).toBe('https://slack.com/api/chat.postMessage');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({ channel: 'C1', text: 'hello' });
  });

  it('throws the Slack error on HTTP-200 ok:false', async () => {
    const { ctx } = makeCtx({ channel: 'CX', text: 'hello' }, conn, () =>
      jsonRes(200, { ok: false, error: 'channel_not_found' }),
    );
    await expect(postMessage.run(ctx as Parameters<typeof postMessage.run>[0])).rejects.toThrow(
      /channel_not_found/,
    );
  });

  it('rejects when neither text nor blocks is provided', async () => {
    const { ctx } = makeCtx({ channel: 'C1' }, conn, () =>
      jsonRes(200, { ok: true, channel: 'C1', ts: '1' }),
    );
    await expect(postMessage.run(ctx as Parameters<typeof postMessage.run>[0])).rejects.toThrow(
      /text message or Block Kit blocks/,
    );
  });
});

describe('delete_message / schedule_message (Web API)', () => {
  const conn = { kind: 'apikey', fields: { botToken: 'xoxb-test-token' } };

  it('deletes via chat.delete', async () => {
    const { ctx, calls } = makeCtx({ channel: 'C1', ts: '1.2' }, conn, () =>
      jsonRes(200, { ok: true, channel: 'C1', ts: '1.2' }),
    );
    const out = await deleteMessage.run(ctx as Parameters<typeof deleteMessage.run>[0]);
    expect(out).toEqual({ ok: true, channel: 'C1', ts: '1.2' });
    expect(calls[0]?.url).toBe('https://slack.com/api/chat.delete');
  });

  it('schedules via chat.scheduleMessage and returns the scheduled id', async () => {
    const { ctx, calls } = makeCtx(
      { channel: 'C1', text: 'later', post_at: 4102444800 },
      conn,
      () =>
        jsonRes(200, {
          ok: true,
          channel: 'C1',
          scheduled_message_id: 'Q1',
          post_at: '4102444800',
        }),
    );
    const out = await scheduleMessage.run(ctx as Parameters<typeof scheduleMessage.run>[0]);
    expect(out).toMatchObject({ ok: true, channel: 'C1', scheduled_message_id: 'Q1' });
    expect(calls[0]?.url).toBe('https://slack.com/api/chat.scheduleMessage');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({
      channel: 'C1',
      post_at: 4102444800,
      text: 'later',
    });
  });
});

describe('find_user_by_email', () => {
  const conn = { kind: 'apikey', fields: { botToken: 'xoxb-test-token' } };

  it('returns found:false on users_not_found instead of throwing', async () => {
    const { ctx } = makeCtx({ email: 'nobody@example.com' }, conn, () =>
      jsonRes(200, { ok: false, error: 'users_not_found' }),
    );
    const out = await findUserByEmail.run(ctx as Parameters<typeof findUserByEmail.run>[0]);
    expect(out).toEqual({ found: false, user: null });
  });

  it('returns the user when matched', async () => {
    const { ctx } = makeCtx({ email: 'a@b.com' }, conn, () =>
      jsonRes(200, { ok: true, user: { id: 'U1', name: 'amy' } }),
    );
    const out = await findUserByEmail.run(ctx as Parameters<typeof findUserByEmail.run>[0]);
    expect(out).toEqual({ found: true, user: { id: 'U1', name: 'amy' } });
  });
});

describe('send_webhook (incoming webhook)', () => {
  const conn = {
    kind: 'custom-header',
    fields: { webhookUrl: 'https://hooks.slack.com/services/T/B/X' },
  };

  it('posts the raw payload to the webhook URL', async () => {
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: '*hi*' } }];
    const { ctx, calls } = makeCtx({ blocks }, conn, () => jsonRes(200, 'ok'));
    const out = await sendWebhook.run(ctx as Parameters<typeof sendWebhook.run>[0]);
    expect(out).toEqual({ ok: true });
    expect(calls[0]?.url).toBe('https://hooks.slack.com/services/T/B/X');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({ blocks, text: ' ' });
  });

  it('throws a clean error on a non-2xx webhook response', async () => {
    const { ctx } = makeCtx({ text: 'hi' }, conn, () => jsonRes(400, 'invalid_payload'));
    await expect(sendWebhook.run(ctx as Parameters<typeof sendWebhook.run>[0])).rejects.toThrow(
      /Slack send webhook message failed/,
    );
  });
});
