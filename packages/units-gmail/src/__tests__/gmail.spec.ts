import { describe, expect, it } from 'vitest';
import {
  buildRaw,
  base64UrlDecode,
  parseMessage,
  matchesFrom,
  collectAttachments,
  type GmailMessage,
} from '../gmail.js';

describe('buildRaw', () => {
  it('round-trips a plain-text message through base64url', () => {
    const raw = buildRaw({ to: 'a@b.com', subject: 'Hello', bodyText: 'Hi there' });
    const decoded = base64UrlDecode(raw);
    expect(decoded).toContain('To: a@b.com');
    expect(decoded).toContain('Subject: Hello');
    expect(decoded).toContain('Content-Type: text/plain; charset="UTF-8"');
    // Body is separated from headers by a blank line.
    expect(decoded.endsWith('Hi there')).toBe(true);
  });

  it('produces URL-safe base64 (no +, /, or =)', () => {
    const raw = buildRaw({ to: 'x@y.com', subject: '??? ~~~ >>>', bodyText: 'sub???>>>' });
    expect(raw).not.toMatch(/[+/=]/);
  });

  it('uses text/html and includes cc/bcc + extra headers when provided', () => {
    const raw = buildRaw({
      to: 'a@b.com',
      cc: 'c@b.com',
      bcc: 'd@b.com',
      subject: 'Re: x',
      bodyHtml: '<b>hi</b>',
      extraHeaders: { 'In-Reply-To': '<abc@mail>' },
    });
    const decoded = base64UrlDecode(raw);
    expect(decoded).toContain('Cc: c@b.com');
    expect(decoded).toContain('Bcc: d@b.com');
    expect(decoded).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(decoded).toContain('In-Reply-To: <abc@mail>');
    expect(decoded.endsWith('<b>hi</b>')).toBe(true);
  });
});

describe('parseMessage', () => {
  it('extracts subject, from and decodes a base64url text/plain body', () => {
    const sample: GmailMessage = {
      id: 'msg123',
      threadId: 'thread123',
      labelIds: ['INBOX', 'UNREAD'],
      snippet: 'a snippet',
      internalDate: '1700000000000',
      payload: {
        mimeType: 'multipart/alternative',
        headers: [
          { name: 'From', value: 'Boss <boss@acme.com>' },
          { name: 'To', value: 'me@me.com' },
          { name: 'Subject', value: 'Invoice #42' },
          { name: 'Date', value: 'Mon, 1 Jan 2024 00:00:00 +0000' },
        ],
        parts: [
          {
            mimeType: 'text/plain',
            body: { data: Buffer.from('Hello body', 'utf8').toString('base64url') },
          },
          {
            mimeType: 'text/html',
            body: { data: Buffer.from('<p>Hello body</p>', 'utf8').toString('base64url') },
          },
        ],
      },
    };
    const parsed = parseMessage(sample);
    expect(parsed.id).toBe('msg123');
    expect(parsed.threadId).toBe('thread123');
    expect(parsed.labelIds).toEqual(['INBOX', 'UNREAD']);
    expect(parsed.subject).toBe('Invoice #42');
    expect(parsed.from).toBe('Boss <boss@acme.com>');
    expect(parsed.to).toBe('me@me.com');
    expect(parsed.bodyText).toBe('Hello body');
    expect(parsed.bodyHtml).toBe('<p>Hello body</p>');
  });

  it('matches headers case-insensitively', () => {
    const parsed = parseMessage({
      payload: { headers: [{ name: 'subject', value: 'lower' }] },
    });
    expect(parsed.subject).toBe('lower');
  });
});

describe('collectAttachments', () => {
  it('recursively collects parts with a filename and attachmentId, skipping inline bodies', () => {
    const payload: GmailMessage['payload'] = {
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', body: { data: 'aGk', size: 2 } },
        {
          mimeType: 'multipart/related',
          parts: [
            {
              mimeType: 'application/pdf',
              filename: 'invoice.pdf',
              body: { attachmentId: 'att-1', size: 1234 },
            },
          ],
        },
        {
          mimeType: 'image/png',
          filename: 'logo.png',
          body: { attachmentId: 'att-2', size: 999 },
        },
      ],
    };
    const atts = collectAttachments(payload);
    expect(atts).toEqual([
      { filename: 'invoice.pdf', mimeType: 'application/pdf', size: 1234, attachmentId: 'att-1' },
      { filename: 'logo.png', mimeType: 'image/png', size: 999, attachmentId: 'att-2' },
    ]);
  });

  it('returns an empty array when there are no attachments', () => {
    expect(collectAttachments({ mimeType: 'text/plain', body: { data: 'aGk' } })).toEqual([]);
    expect(collectAttachments(undefined)).toEqual([]);
  });
});

describe('matchesFrom', () => {
  it('does case-insensitive substring matching', () => {
    expect(matchesFrom('Boss <boss@acme.com>', 'acme.com')).toBe(true);
    expect(matchesFrom('Boss <boss@acme.com>', 'ACME')).toBe(true);
    expect(matchesFrom('Boss <boss@acme.com>', 'other.com')).toBe(false);
  });

  it('treats /pattern/ as a regex', () => {
    expect(matchesFrom('boss@acme.com', '/@acme\\.com$/')).toBe(true);
    expect(matchesFrom('boss@other.com', '/@acme\\.com$/')).toBe(false);
  });
});
