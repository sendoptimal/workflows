/**
 * @ncb/auth/mailer — transactional auth emails.
 *
 * Drivers (selected by MAIL_DRIVER, auto-detected if unset):
 *   - 'ses'  → AWS SES v2 via @aws-sdk/client-sesv2 (production)
 *   - 'smtp' → nodemailer SMTP transport (Mailpit in dev, any relay otherwise)
 *   - 'none' → no-op console logger (tests / early boot)
 *
 * Auto-detection: MAIL_DRIVER → SES_FROM+AWS_REGION (ses) → SMTP_HOST (smtp) → none.
 *
 * Templates are EJS files under src/templates/, copied to dist/templates/ by
 * the package build script.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
import ejs from 'ejs';
import nodemailer, { type Transporter } from 'nodemailer';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

export type MailDriver = 'ses' | 'smtp' | 'none';
export type EmailTemplate = 'verify-email' | 'reset-password' | 'org-invite';

export interface SendMailInput {
  to: string;
  subject: string;
  template: EmailTemplate;
  data: Record<string, unknown>;
}

export interface Mailer {
  send(input: SendMailInput): Promise<void>;
}

const moduleDir = dirname(fileURLToPath(import.meta.url));
const templatesDir = resolvePath(moduleDir, 'templates');
const templateCache = new Map<string, string>();

async function loadTemplate(name: string): Promise<string> {
  const cached = templateCache.get(name);
  if (cached !== undefined) return cached;
  const source = await readFile(resolvePath(templatesDir, `${name}.ejs`), 'utf8');
  templateCache.set(name, source);
  return source;
}

async function renderHtml(
  template: EmailTemplate,
  data: Record<string, unknown>,
  subject: string,
): Promise<string> {
  const [layout, body] = await Promise.all([loadTemplate('layout'), loadTemplate(template)]);
  const renderedBody = ejs.render(body, data);
  return ejs.render(layout, { subject, body: renderedBody });
}

function detectDriver(): MailDriver {
  const explicit = process.env.MAIL_DRIVER?.toLowerCase();
  if (explicit === 'ses' || explicit === 'smtp' || explicit === 'none') return explicit;
  if (process.env.SES_FROM && process.env.AWS_REGION) return 'ses';
  if (process.env.SMTP_HOST) return 'smtp';
  return 'none';
}

function consoleMailer(): Mailer {
  return {
    send({ to, subject, template, data }) {
      console.warn(
        `[mailer:noop] "${subject}" → ${to} (${template}) ${JSON.stringify(data)}`,
      );
      return Promise.resolve();
    },
  };
}

function smtpMailer(): Mailer {
  const host = process.env.SMTP_HOST ?? 'localhost';
  const port = Number(process.env.SMTP_PORT ?? 1025);
  const secure = process.env.SMTP_SECURE === 'true';
  const user = process.env.SMTP_USER ?? '';
  const pass = process.env.SMTP_PASSWORD ?? '';
  const from = process.env.SMTP_FROM ?? 'WishupFlow <noreply@wishupflow.local>';

  const transporter: Transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: user && pass ? { user, pass } : undefined,
  });

  return {
    async send({ to, subject, template, data }) {
      const html = await renderHtml(template, data, subject);
      await transporter.sendMail({ from, to, subject, html });
    },
  };
}

function sesMailer(): Mailer {
  const region = process.env.AWS_REGION ?? process.env.SES_REGION;
  if (!region) {
    throw new Error('SES mailer requires AWS_REGION (or SES_REGION) to be set.');
  }
  const from = process.env.SES_FROM ?? process.env.SMTP_FROM;
  if (!from) {
    throw new Error('SES mailer requires SES_FROM (or SMTP_FROM) to be set.');
  }
  const configurationSetName = process.env.SES_CONFIGURATION_SET;
  // Credentials come from the default AWS provider chain (env / shared
  // credentials / IAM role). SES_ENDPOINT enables localstack-style overrides.
  const endpoint = process.env.SES_ENDPOINT;
  const client = new SESv2Client({ region, ...(endpoint ? { endpoint } : {}) });

  return {
    async send({ to, subject, template, data }) {
      const html = await renderHtml(template, data, subject);
      const command = new SendEmailCommand({
        FromEmailAddress: from,
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: { Html: { Data: html, Charset: 'UTF-8' } },
          },
        },
        ...(configurationSetName ? { ConfigurationSetName: configurationSetName } : {}),
      });
      await client.send(command);
    },
  };
}

let _mailer: Mailer | undefined;

export function getMailer(): Mailer {
  if (_mailer) return _mailer;
  const driver = detectDriver();
  switch (driver) {
    case 'ses':
      _mailer = sesMailer();
      break;
    case 'smtp':
      _mailer = smtpMailer();
      break;
    case 'none':
      _mailer = consoleMailer();
      break;
  }
  return _mailer;
}

export function resetMailerForTests(): void {
  _mailer = undefined;
}
