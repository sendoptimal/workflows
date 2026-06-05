import { describe, it, expect, beforeEach } from 'vitest';
import { getMailer, resetMailerForTests } from '../src/mailer.js';

describe('mailer', () => {
  beforeEach(() => {
    resetMailerForTests();
    delete process.env.SMTP_HOST;
  });

  it('returns a no-op mailer when SMTP_HOST is unset', async () => {
    const mailer = getMailer();
    await expect(
      mailer.send({
        to: 'a@example.com',
        subject: 'hi',
        template: 'verify-email',
        data: { name: 'A', url: 'https://example.com/v' },
      }),
    ).resolves.toBeUndefined();
  });
});
