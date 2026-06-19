import { describe, it, expect } from 'vitest';
import type { SafeFetchResponse } from '@ncb/sdk';
import {
  createMember,
  createPost,
  findAuthor,
  findMember,
  listMembers,
  updateMember,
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
  method: string;
  body: string;
}

/** A connection with a valid-looking Ghost Admin API key + site URL. */
const conn = {
  kind: 'apikey' as const,
  fields: {
    adminApiKey: `${'a'.repeat(24)}:${'b'.repeat(64)}`,
    apiUrl: 'https://demo.ghost.io',
  },
};

/** Build a run-context double that records requests and replies per URL. */
function makeCtx<I>(inputs: I, responder: (url: string) => SafeFetchResponse) {
  const calls: Call[] = [];
  const fetch = (url: string, opts?: { method?: string; body?: string | Uint8Array }) => {
    calls.push({
      url,
      method: opts?.method ?? 'GET',
      body: typeof opts?.body === 'string' ? opts.body : '',
    });
    return Promise.resolve(responder(url));
  };
  return { ctx: { inputs, connection: conn, fetch } as unknown, calls };
}

type Run<U extends { run: (ctx: never) => unknown }> = Parameters<U['run']>[0];

describe('create_member', () => {
  it('unwraps the { members: [...] } envelope to the member itself', async () => {
    const { ctx, calls } = makeCtx({ email: 'a@b.com', name: 'Ann' }, () =>
      jsonRes(201, { members: [{ id: 'm1', email: 'a@b.com', name: 'Ann', tiers: [] }] }),
    );
    const out = (await createMember.run(ctx as Run<typeof createMember>)) as Record<
      string,
      unknown
    >;
    // Unwrapped: the id is at the top level, not output.members[0].id.
    expect(out.id).toBe('m1');
    expect(out.email).toBe('a@b.com');
    // Passthrough keeps fields not in the schema (e.g. `tiers`).
    expect(out.tiers).toEqual([]);
    expect(calls[0]?.method).toBe('POST');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      members: [{ email: 'a@b.com', name: 'Ann' }],
    });
  });

  it('throws a clean Ghost error on a 422 (duplicate email) instead of returning the error body', async () => {
    const { ctx } = makeCtx({ email: 'dupe@b.com' }, () =>
      jsonRes(422, { errors: [{ message: 'Member already exists' }] }),
    );
    await expect(createMember.run(ctx as Run<typeof createMember>)).rejects.toThrow(
      /Ghost create member failed \(HTTP 422\).*Member already exists/,
    );
  });
});

describe('update_member', () => {
  it('PUTs only provided fields and unwraps the result', async () => {
    const { ctx, calls } = makeCtx({ memberId: 'm9', name: 'New' }, () =>
      jsonRes(200, { members: [{ id: 'm9', email: 'x@y.com', name: 'New' }] }),
    );
    const out = (await updateMember.run(ctx as Run<typeof updateMember>)) as Record<
      string,
      unknown
    >;
    expect(out.id).toBe('m9');
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.url).toContain('/members/m9/');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({ members: [{ name: 'New' }] });
  });
});

describe('find_member', () => {
  it('returns found:true with the member when one matches', async () => {
    const { ctx, calls } = makeCtx({ email: 'a@b.com' }, () =>
      jsonRes(200, { members: [{ id: 'm1', email: 'a@b.com' }] }),
    );
    const out = await findMember.run(ctx as Run<typeof findMember>);
    expect(out.found).toBe(true);
    expect(out.member?.id).toBe('m1');
    expect(decodeURIComponent(calls[0]?.url ?? '')).toContain("filter=email:'a@b.com'");
  });

  it('returns found:false with member:null when none matches (no throw)', async () => {
    const { ctx } = makeCtx({ email: 'nobody@b.com' }, () => jsonRes(200, { members: [] }));
    const out = await findMember.run(ctx as Run<typeof findMember>);
    expect(out).toEqual({ found: false, member: null });
  });
});

describe('find_author', () => {
  it('searches /users/ by slug and unwraps the match', async () => {
    const { ctx, calls } = makeCtx({ slug: 'jane' }, () =>
      jsonRes(200, { users: [{ id: 'u1', name: 'Jane', slug: 'jane' }] }),
    );
    const out = await findAuthor.run(ctx as Run<typeof findAuthor>);
    expect(out.found).toBe(true);
    expect(out.author?.id).toBe('u1');
    expect(calls[0]?.url).toContain('/users/');
    expect(decodeURIComponent(calls[0]?.url ?? '')).toContain("filter=slug:'jane'");
  });

  it('throws when neither email nor slug is supplied', async () => {
    const { ctx } = makeCtx({}, () => jsonRes(200, { users: [] }));
    await expect(findAuthor.run(ctx as Run<typeof findAuthor>)).rejects.toThrow(/email or a slug/);
  });
});

describe('create_post scheduled handling', () => {
  it('rejects status=scheduled without a publish date before calling Ghost', async () => {
    let called = false;
    const { ctx } = makeCtx({ title: 'T', status: 'scheduled', featured: false }, () => {
      called = true;
      return jsonRes(200, { posts: [{ id: 'p1' }] });
    });
    await expect(createPost.run(ctx as Run<typeof createPost>)).rejects.toThrow(
      /future Publish Date is required/,
    );
    expect(called).toBe(false);
  });

  it('sends published_at when scheduling with a date and unwraps the post', async () => {
    const when = '2099-01-01T00:00:00.000Z';
    const { ctx, calls } = makeCtx(
      { title: 'T', status: 'scheduled', publishedAt: when, featured: false },
      () => jsonRes(201, { posts: [{ id: 'p1', title: 'T', status: 'scheduled' }] }),
    );
    const out = (await createPost.run(ctx as Run<typeof createPost>)) as Record<string, unknown>;
    expect(out.id).toBe('p1');
    expect(calls[0]?.url).toContain('source=html');
    const sent = JSON.parse(calls[0]?.body ?? '{}') as { posts: Record<string, unknown>[] };
    expect(sent.posts[0]).toMatchObject({
      title: 'T',
      status: 'scheduled',
      published_at: when,
    });
  });
});

describe('list_members', () => {
  it('returns the list envelope and routes errors through assertOk', async () => {
    const { ctx } = makeCtx({ limit: 5 }, () =>
      jsonRes(200, { members: [{ id: 'm1', email: 'a@b.com' }], meta: { pagination: {} } }),
    );
    const out = (await listMembers.run(ctx as Run<typeof listMembers>)) as { members: unknown[] };
    expect(out.members).toHaveLength(1);

    const { ctx: badCtx } = makeCtx({ limit: 5 }, () =>
      jsonRes(401, { errors: [{ message: 'Unauthorized' }] }),
    );
    await expect(listMembers.run(badCtx as Run<typeof listMembers>)).rejects.toThrow(/HTTP 401/);
  });
});
