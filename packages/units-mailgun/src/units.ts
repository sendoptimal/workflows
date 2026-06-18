/**
 * Mailgun actions. Each unit calls the Mailgun REST API
 * (https://documentation.mailgun.com/docs/mailgun/api-reference) with HTTP Basic
 * auth and surfaces failures through `assertOk` so the user sees Mailgun's own
 * error text (plus region/sandbox guidance) rather than a generic failure.
 *
 * Mailgun expects form-encoded bodies. For sends without file attachments,
 * `application/x-www-form-urlencoded` is accepted (multipart/form-data is only
 * required to attach files), so we use URLSearchParams.
 */
import { z } from 'zod';
import { assertOk, defineUnit } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem } from '@ncb/sdk';
import { authHeader, baseUrl, mailgunHint, requireDomain } from './client.js';

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

// ─── loadOptions ──────────────────────────────────────────────────────────

/** Stored templates for the connection's domain → the Send Email `template` dropdown. */
async function loadTemplates(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const domain = requireDomain(ctx.connection);
  const res = await ctx.fetch(
    `${baseUrl(ctx.connection)}/v3/${encodeURIComponent(domain)}/templates?limit=100`,
    { headers: { Authorization: authHeader(ctx.connection) } },
  );
  await assertOk(res, { provider: 'Mailgun', action: 'list templates', hint: mailgunHint });
  const body = await res.json<{ items?: { name: string; description?: string }[] }>();
  return (body.items ?? []).map((t) => ({
    label: t.description ? `${t.name} — ${t.description}` : t.name,
    value: t.name,
  }));
}

/** Mailing lists on the account → list-member dropdowns. */
async function loadLists(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const res = await ctx.fetch(`${baseUrl(ctx.connection)}/v3/lists/pages?limit=100`, {
    headers: { Authorization: authHeader(ctx.connection) },
  });
  await assertOk(res, { provider: 'Mailgun', action: 'list mailing lists', hint: mailgunHint });
  const body = await res.json<{ items?: { address: string; name?: string }[] }>();
  return (body.items ?? []).map((l) => ({
    label: l.name ? `${l.name} <${l.address}>` : l.address,
    value: l.address,
  }));
}

/** Members of the selected list → the Remove Member `memberAddress` dropdown. */
async function loadListMembers(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const list = ctx.dependsOn.listAddress;
  if (typeof list !== 'string' || !list) return [];
  const res = await ctx.fetch(
    `${baseUrl(ctx.connection)}/v3/lists/${encodeURIComponent(list)}/members/pages?limit=100`,
    { headers: { Authorization: authHeader(ctx.connection) } },
  );
  await assertOk(res, { provider: 'Mailgun', action: 'list members', hint: mailgunHint });
  const body = await res.json<{ items?: { address: string; name?: string }[] }>();
  return (body.items ?? []).map((m) => ({
    label: m.name ? `${m.name} <${m.address}>` : m.address,
    value: m.address,
  }));
}

// ─── Send Email ─────────────────────────────────────────────────────────────

export const sendEmail = defineUnit({
  key: 'send_email',
  displayName: 'Send Email',
  description: 'Send an email through Mailgun, with inline content or a stored template.',
  category: 'communication',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    from: z.string().min(3).describe('Sender address, e.g. "Acme <postmaster@mg.example.com>".'),
    to: z.string().min(3).describe('Recipient address(es). Comma-separated for multiple.'),
    subject: z.string().describe('Email subject line.'),
    text: z.string().optional().describe('Plain-text body. Provide text, html, or a template.'),
    html: z.string().optional().describe('HTML body. Provide text, html, or a template.'),
    template: z.string().optional().meta({
      title: 'Template',
      description: 'Pick a stored Mailgun template (leave empty to send inline text/html).',
    }),
    templateVariables: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Template Variables',
      description:
        'Values for the template’s {{handlebars}} placeholders (sent as h:X-Mailgun-Variables).',
    }),
    cc: z.string().optional().describe('CC address(es), comma-separated.'),
    bcc: z.string().optional().describe('BCC address(es), comma-separated.'),
    replyTo: z.string().optional().describe('Reply-To address (sent as h:Reply-To).'),
    tags: z.array(z.string()).max(3).optional().describe('Up to 3 analytics tags (o:tag).'),
    deliveryTime: z
      .string()
      .optional()
      .describe('RFC 2822 date to schedule delivery (o:deliverytime).'),
    testMode: z
      .boolean()
      .default(false)
      .describe('If true, Mailgun accepts the message but does not send it (o:testmode).'),
  }),
  outputs: z.object({ id: z.string(), message: z.string() }),
  loadOptions: { template: loadTemplates },
  run: async (ctx) => {
    if (!ctx.inputs.text && !ctx.inputs.html && !ctx.inputs.template) {
      throw new Error('Provide a plain-text body, an HTML body, or a template to send.');
    }
    const domain = requireDomain(ctx.connection);
    const form = new URLSearchParams();
    form.append('from', ctx.inputs.from);
    form.append('to', ctx.inputs.to);
    form.append('subject', ctx.inputs.subject);
    if (ctx.inputs.text) form.append('text', ctx.inputs.text);
    if (ctx.inputs.html) form.append('html', ctx.inputs.html);
    if (ctx.inputs.cc) form.append('cc', ctx.inputs.cc);
    if (ctx.inputs.bcc) form.append('bcc', ctx.inputs.bcc);
    if (ctx.inputs.replyTo) form.append('h:Reply-To', ctx.inputs.replyTo);
    if (ctx.inputs.template) form.append('template', ctx.inputs.template);
    if (ctx.inputs.templateVariables && Object.keys(ctx.inputs.templateVariables).length > 0) {
      form.append('h:X-Mailgun-Variables', JSON.stringify(ctx.inputs.templateVariables));
    }
    for (const tag of ctx.inputs.tags ?? []) form.append('o:tag', tag);
    if (ctx.inputs.deliveryTime) form.append('o:deliverytime', ctx.inputs.deliveryTime);
    if (ctx.inputs.testMode) form.append('o:testmode', 'yes');

    const res = await ctx.fetch(
      `${baseUrl(ctx.connection)}/v3/${encodeURIComponent(domain)}/messages`,
      {
        method: 'POST',
        headers: { Authorization: authHeader(ctx.connection), ...FORM_HEADERS },
        body: form.toString(),
      },
    );
    await assertOk(res, { provider: 'Mailgun', action: 'send email', hint: mailgunHint });
    return res.json<{ id: string; message: string }>();
  },
});

// ─── Validate Email ───────────────────────────────────────────────────────

export const validateEmail = defineUnit({
  key: 'validate_email',
  displayName: 'Validate Email',
  description: 'Check whether an email address is deliverable using Mailgun validation.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    address: z.string().min(3).describe('Email address to validate.'),
  }),
  outputs: z.object({
    address: z.string(),
    result: z.string(),
    risk: z.string().optional(),
    didYouMean: z.string().nullable().optional(),
    isDisposableAddress: z.boolean().optional(),
    isRoleAddress: z.boolean().optional(),
    reason: z.array(z.string()).optional(),
  }),
  run: async (ctx) => {
    const params = new URLSearchParams({ address: ctx.inputs.address });
    const res = await ctx.fetch(
      `${baseUrl(ctx.connection)}/v4/address/validate?${params.toString()}`,
      {
        headers: { Authorization: authHeader(ctx.connection) },
      },
    );
    await assertOk(res, { provider: 'Mailgun', action: 'validate email', hint: mailgunHint });
    const body = await res.json<{
      address?: string;
      result?: string;
      risk?: string;
      did_you_mean?: string | null;
      is_disposable_address?: boolean;
      is_role_address?: boolean;
      reason?: string[];
    }>();
    return {
      address: body.address ?? ctx.inputs.address,
      result: body.result ?? 'unknown',
      risk: body.risk,
      didYouMean: body.did_you_mean ?? null,
      isDisposableAddress: body.is_disposable_address,
      isRoleAddress: body.is_role_address,
      reason: body.reason,
    };
  },
});

// ─── Mailing lists ──────────────────────────────────────────────────────────

export const createMailingList = defineUnit({
  key: 'create_mailing_list',
  displayName: 'Create Mailing List',
  description: 'Create a Mailgun mailing list (a single address that forwards to members).',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    address: z.string().min(3).describe('List address, e.g. "team@mg.example.com".'),
    name: z.string().optional().describe('Human-friendly list name.'),
    description: z.string().optional(),
    accessLevel: z
      .enum(['readonly', 'members', 'everyone'])
      .default('readonly')
      .describe('Who may post to the list.'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const form = new URLSearchParams();
    form.append('address', ctx.inputs.address);
    if (ctx.inputs.name) form.append('name', ctx.inputs.name);
    if (ctx.inputs.description) form.append('description', ctx.inputs.description);
    form.append('access_level', ctx.inputs.accessLevel);
    const res = await ctx.fetch(`${baseUrl(ctx.connection)}/v3/lists`, {
      method: 'POST',
      headers: { Authorization: authHeader(ctx.connection), ...FORM_HEADERS },
      body: form.toString(),
    });
    await assertOk(res, { provider: 'Mailgun', action: 'create mailing list', hint: mailgunHint });
    return res.json();
  },
});

export const addListMember = defineUnit({
  key: 'add_list_member',
  displayName: 'Add Mailing List Member',
  description: 'Add (or update) a member of a Mailgun mailing list.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    listAddress: z
      .string()
      .meta({ title: 'Mailing List', description: 'The list to add the member to.' }),
    address: z.string().min(3).describe('Member email address.'),
    name: z.string().optional().describe('Member name.'),
    vars: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Member Variables',
      description: 'Arbitrary key/value metadata stored on the member.',
    }),
    subscribed: z.boolean().default(true).describe('Whether the member receives mail.'),
    upsert: z.boolean().default(true).describe('Update the member if the address already exists.'),
  }),
  outputs: z.unknown(),
  loadOptions: { listAddress: loadLists },
  run: async (ctx) => {
    const form = new URLSearchParams();
    form.append('address', ctx.inputs.address);
    if (ctx.inputs.name) form.append('name', ctx.inputs.name);
    if (ctx.inputs.vars) form.append('vars', JSON.stringify(ctx.inputs.vars));
    form.append('subscribed', ctx.inputs.subscribed ? 'yes' : 'no');
    form.append('upsert', ctx.inputs.upsert ? 'yes' : 'no');
    const res = await ctx.fetch(
      `${baseUrl(ctx.connection)}/v3/lists/${encodeURIComponent(ctx.inputs.listAddress)}/members`,
      {
        method: 'POST',
        headers: { Authorization: authHeader(ctx.connection), ...FORM_HEADERS },
        body: form.toString(),
      },
    );
    await assertOk(res, { provider: 'Mailgun', action: 'add list member', hint: mailgunHint });
    return res.json();
  },
});

export const removeListMember = defineUnit({
  key: 'remove_list_member',
  displayName: 'Remove Mailing List Member',
  description: 'Remove a member from a Mailgun mailing list.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    listAddress: z
      .string()
      .meta({ title: 'Mailing List', description: 'The list to remove the member from.' }),
    memberAddress: z
      .string()
      .meta({ title: 'Member', description: 'The member address to remove.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { listAddress: loadLists, memberAddress: loadListMembers },
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${baseUrl(ctx.connection)}/v3/lists/${encodeURIComponent(ctx.inputs.listAddress)}/members/${encodeURIComponent(ctx.inputs.memberAddress)}`,
      { method: 'DELETE', headers: { Authorization: authHeader(ctx.connection) } },
    );
    await assertOk(res, { provider: 'Mailgun', action: 'remove list member', hint: mailgunHint });
    return res.json();
  },
});

export const mailgunUnits = [
  sendEmail,
  validateEmail,
  createMailingList,
  addListMember,
  removeListMember,
] as const;
