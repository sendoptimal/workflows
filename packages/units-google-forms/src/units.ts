import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem } from '@ncb/sdk';

const FORMS = 'https://forms.googleapis.com/v1';
const DRIVE = 'https://www.googleapis.com/drive/v3';

function tok(ctx: { connection: unknown }): string {
  return (ctx.connection as { accessToken: string }).accessToken;
}
function auth(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${tok(ctx)}` };
}
function json(ctx: { connection: unknown }): Record<string, string> {
  return { ...auth(ctx), 'Content-Type': 'application/json' };
}

// ─── loadOptions ──────────────────────────────────────────────────────────────

/** Lists all Google Forms the user owns or has access to. */
async function loadForms(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const params = new URLSearchParams({
    q: "mimeType='application/vnd.google-apps.form' and trashed=false",
    fields: 'files(id,name)',
    pageSize: '100',
    orderBy: 'modifiedTime desc',
  });
  const res = await ctx.fetch(`${DRIVE}/files?${params}`, {
    headers: { Authorization: `Bearer ${tok(ctx)}` },
  });
  const body = await res.json<{ files?: { id: string; name: string }[] }>();
  return (body.files ?? []).map((f) => ({ label: f.name, value: f.id }));
}

// Keep exported for backwards compat with trigger
export const formResponseSchema = z.unknown();

// ═══════════════════════════════════════════════════════════════════════════════
// READ
// ═══════════════════════════════════════════════════════════════════════════════

export const formsGetForm = defineUnit({
  key: 'forms_get',
  displayName: 'Get Form',
  description: 'Get a Google Form — title, description, questions, and sharing link.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form', description: 'Select your Google Form' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId } = ctx.inputs as { formId: string };
    const res = await ctx.fetch(`${FORMS}/forms/${encodeURIComponent(formId)}`, { headers: auth(ctx) });
    return res.json();
  },
});

export const formsListResponses = defineUnit({
  key: 'forms_list_responses',
  displayName: 'Get All Form Responses',
  description: 'Retrieve all responses for a Google Form, with full answer data.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    pageSize: z.number().int().min(1).max(5000).default(100).optional()
      .meta({ title: 'Page Size', description: 'Max responses to return (up to 5,000)' }),
    filter: z.string().optional()
      .meta({ title: 'Filter', description: 'e.g. timestamp > 2024-01-01T00:00:00Z' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, pageSize = 100, filter: filterExpr } = ctx.inputs as {
      formId: string; pageSize?: number; filter?: string;
    };
    const params = new URLSearchParams({ pageSize: String(pageSize) });
    if (filterExpr) params.set('filter', filterExpr);
    const res = await ctx.fetch(`${FORMS}/forms/${encodeURIComponent(formId)}/responses?${params}`, { headers: auth(ctx) });
    return res.json();
  },
});

export const formsGetResponse = defineUnit({
  key: 'forms_get_response',
  displayName: 'Get Form Response',
  description: 'Retrieve a single Form response by its response ID.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    responseId: z.string().meta({ title: 'Response ID', description: 'The unique ID of the form response' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, responseId } = ctx.inputs as { formId: string; responseId: string };
    const res = await ctx.fetch(
      `${FORMS}/forms/${encodeURIComponent(formId)}/responses/${encodeURIComponent(responseId)}`,
      { headers: auth(ctx) },
    );
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// WRITE (Forms API write operations — structure, not responses)
// ═══════════════════════════════════════════════════════════════════════════════

export const formsCreateForm = defineUnit({
  key: 'forms_create',
  displayName: 'Create Form',
  description: 'Create a new blank Google Form.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z.string().meta({ title: 'Form Title', description: 'Title shown at the top of the form' }),
    documentTitle: z.string().optional()
      .meta({ title: 'Drive File Name', description: 'Name shown in Google Drive (defaults to form title)' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { title, documentTitle } = ctx.inputs as { title: string; documentTitle?: string };
    const res = await ctx.fetch(`${FORMS}/forms`, {
      method: 'POST',
      headers: json(ctx),
      body: JSON.stringify({ info: { title, documentTitle: documentTitle ?? title } }),
    });
    return res.json();
  },
});

export const formsAddQuestion = defineUnit({
  key: 'forms_add_question',
  displayName: 'Add Question to Form',
  description: 'Add a short answer, paragraph, multiple choice, checkbox, or dropdown question.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    questionTitle: z.string().meta({ title: 'Question Text', description: 'The question to ask respondents' }),
    questionType: z.enum(['SHORT_ANSWER', 'PARAGRAPH', 'MULTIPLE_CHOICE', 'CHECKBOX', 'DROPDOWN'])
      .meta({ title: 'Question Type' }),
    required: z.boolean().default(false).meta({ title: 'Required', description: 'Respondents must answer this question' }),
    options: z.array(z.string()).optional()
      .meta({ title: 'Answer Options', description: 'List of choices (for Multiple Choice, Checkbox, Dropdown)' }),
    insertAtIndex: z.number().int().min(0).optional()
      .meta({ title: 'Insert At Position', description: '0 = first question. Leave blank to add at the end.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, questionTitle, questionType, required, options, insertAtIndex } = ctx.inputs as {
      formId: string; questionTitle: string; questionType: string;
      required: boolean; options?: string[]; insertAtIndex?: number;
    };
    const questionItem: Record<string, unknown> = { title: questionTitle };
    if (questionType === 'SHORT_ANSWER') {
      questionItem.questionItem = { question: { required, textQuestion: { paragraph: false } } };
    } else if (questionType === 'PARAGRAPH') {
      questionItem.questionItem = { question: { required, textQuestion: { paragraph: true } } };
    } else if (['MULTIPLE_CHOICE', 'CHECKBOX', 'DROPDOWN'].includes(questionType)) {
      questionItem.questionItem = {
        question: {
          required,
          choiceQuestion: {
            type: questionType,
            options: (options ?? []).map((v) => ({ value: v })),
          },
        },
      };
    }
    const location = insertAtIndex !== undefined ? { index: insertAtIndex } : {};
    const res = await ctx.fetch(`${FORMS}/forms/${encodeURIComponent(formId)}:batchUpdate`, {
      method: 'POST',
      headers: json(ctx),
      body: JSON.stringify({
        requests: [{ createItem: { item: questionItem, location } }],
      }),
    });
    return res.json();
  },
});

export const formsUpdateFormInfo = defineUnit({
  key: 'forms_update_info',
  displayName: 'Update Form Info',
  description: 'Update the title, description, or confirmation message of a Google Form.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    title: z.string().optional().meta({ title: 'Form Title', description: 'New title for the form' }),
    description: z.string().optional().meta({ title: 'Description', description: 'Text shown below the form title' }),
    confirmationMessage: z.string().optional().meta({ title: 'Confirmation Message', description: 'Message shown to respondents after they submit' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, title, description, confirmationMessage } = ctx.inputs as {
      formId: string; title?: string; description?: string; confirmationMessage?: string;
    };
    const updateMask: string[] = [];
    const info: Record<string, unknown> = {};
    if (title) { info.title = title; updateMask.push('info.title'); }
    if (description) { info.description = description; updateMask.push('info.description'); }
    const settings: Record<string, unknown> = {};
    if (confirmationMessage) {
      settings.quizSettings = {};
      updateMask.push('settings.submitMessage');
    }
    const res = await ctx.fetch(`${FORMS}/forms/${encodeURIComponent(formId)}:batchUpdate`, {
      method: 'POST',
      headers: json(ctx),
      body: JSON.stringify({
        requests: [
          ...(Object.keys(info).length > 0 ? [{ updateFormInfo: { info, updateMask: updateMask.join(',') } }] : []),
        ],
      }),
    });
    return res.json();
  },
});

export const formsDeleteItem = defineUnit({
  key: 'forms_delete_item',
  displayName: 'Delete Form Question',
  description: 'Delete a question or section from a Google Form by its item index.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    itemIndex: z.number().int().min(0)
      .meta({ title: 'Question Position', description: '0-based index of the question to delete (0 = first question)' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, itemIndex } = ctx.inputs as { formId: string; itemIndex: number };
    const res = await ctx.fetch(`${FORMS}/forms/${encodeURIComponent(formId)}:batchUpdate`, {
      method: 'POST',
      headers: json(ctx),
      body: JSON.stringify({ requests: [{ deleteItem: { location: { index: itemIndex } } }] }),
    });
    return res.json();
  },
});
