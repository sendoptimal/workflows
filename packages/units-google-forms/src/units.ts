import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import {
  FORMS,
  fetchQuestionTitles,
  formsGet,
  formsPost,
  loadForms,
  mapResponse,
} from './client.js';

const ICON = 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png';

// Kept for backwards compat with anything importing it.
export const formResponseSchema = z.unknown();

// ═══════════════════════════════════════════════════════════════════════════════
// READ
// ═══════════════════════════════════════════════════════════════════════════════

export const formsGetForm = defineUnit({
  key: 'forms_get',
  displayName: 'Get Form',
  description: 'Get a Google Form — title, description, questions, and sharing link.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form', description: 'Select your Google Form' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) =>
    formsGet(
      ctx.fetch,
      ctx.connection,
      `${FORMS}/forms/${encodeURIComponent(ctx.inputs.formId)}`,
      'get form',
    ),
});

export const formsListResponses = defineUnit({
  key: 'forms_list_responses',
  displayName: 'Get All Form Responses',
  description: 'Retrieve responses for a Google Form, with answers mapped by question title.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    pageSize: z
      .number()
      .int()
      .min(1)
      .max(5000)
      .default(100)
      .optional()
      .meta({ title: 'Page Size', description: 'Max responses to return (up to 5,000)' }),
    filter: z
      .string()
      .optional()
      .meta({ title: 'Filter', description: 'e.g. timestamp > 2024-01-01T00:00:00Z' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, pageSize = 100, filter: filterExpr } = ctx.inputs;
    const titles = await fetchQuestionTitles(ctx.fetch, ctx.connection, formId);
    const params = new URLSearchParams({ pageSize: String(pageSize) });
    if (filterExpr) params.set('filter', filterExpr);
    const body = await formsGet<{ responses?: Parameters<typeof mapResponse>[0][] }>(
      ctx.fetch,
      ctx.connection,
      `${FORMS}/forms/${encodeURIComponent(formId)}/responses?${params.toString()}`,
      'list responses',
    );
    return { responses: (body.responses ?? []).map((r) => mapResponse(r, titles)) };
  },
});

export const formsGetResponse = defineUnit({
  key: 'forms_get_response',
  displayName: 'Get Form Response',
  description: 'Retrieve a single Form response by ID, with answers mapped by question title.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    responseId: z
      .string()
      .meta({ title: 'Response ID', description: 'The unique ID of the form response' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, responseId } = ctx.inputs;
    const titles = await fetchQuestionTitles(ctx.fetch, ctx.connection, formId);
    const raw = await formsGet<Parameters<typeof mapResponse>[0]>(
      ctx.fetch,
      ctx.connection,
      `${FORMS}/forms/${encodeURIComponent(formId)}/responses/${encodeURIComponent(responseId)}`,
      'get response',
    );
    return mapResponse(raw, titles);
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// WRITE (form structure — needs the forms.body scope)
// ═══════════════════════════════════════════════════════════════════════════════

export const formsCreateForm = defineUnit({
  key: 'forms_create',
  displayName: 'Create Form',
  description: 'Create a new blank Google Form. (Add questions afterward with "Add Question".)',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z
      .string()
      .meta({ title: 'Form Title', description: 'Title shown at the top of the form' }),
    documentTitle: z
      .string()
      .optional()
      .meta({
        title: 'Drive File Name',
        description: 'Name in Google Drive — set at creation only; not editable later via API.',
      }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { title, documentTitle } = ctx.inputs;
    return formsPost(
      ctx.fetch,
      ctx.connection,
      `${FORMS}/forms`,
      { info: { title, documentTitle: documentTitle ?? title } },
      'create form',
    );
  },
});

export const formsAddQuestion = defineUnit({
  key: 'forms_add_question',
  displayName: 'Add Question to Form',
  description: 'Add a short answer, paragraph, multiple choice, checkbox, or dropdown question.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    questionTitle: z
      .string()
      .meta({ title: 'Question Text', description: 'The question to ask respondents' }),
    questionType: z
      .enum(['SHORT_ANSWER', 'PARAGRAPH', 'MULTIPLE_CHOICE', 'CHECKBOX', 'DROPDOWN'])
      .meta({ title: 'Question Type' }),
    required: z
      .boolean()
      .default(false)
      .meta({ title: 'Required', description: 'Respondents must answer this question' }),
    options: z
      .array(z.string())
      .optional()
      .meta({
        title: 'Answer Options',
        description: 'List of choices (for Multiple Choice, Checkbox, Dropdown)',
      }),
    insertAtIndex: z
      .number()
      .int()
      .min(0)
      .optional()
      .meta({
        title: 'Insert At Position',
        description: '0 = first question. Leave blank to add at the end.',
      }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, questionTitle, questionType, required, options, insertAtIndex } = ctx.inputs;
    const questionItem: Record<string, unknown> = { title: questionTitle };
    if (questionType === 'SHORT_ANSWER') {
      questionItem.questionItem = { question: { required, textQuestion: { paragraph: false } } };
    } else if (questionType === 'PARAGRAPH') {
      questionItem.questionItem = { question: { required, textQuestion: { paragraph: true } } };
    } else {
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
    return formsPost(
      ctx.fetch,
      ctx.connection,
      `${FORMS}/forms/${encodeURIComponent(formId)}:batchUpdate`,
      { requests: [{ createItem: { item: questionItem, location } }] },
      'add question',
    );
  },
});

export const formsUpdateFormInfo = defineUnit({
  key: 'forms_update_info',
  displayName: 'Update Form Info',
  description: 'Update the title or description of a Google Form.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    title: z
      .string()
      .optional()
      .meta({ title: 'Form Title', description: 'New title for the form' }),
    description: z
      .string()
      .optional()
      .meta({ title: 'Description', description: 'Text shown below the form title' }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, title, description } = ctx.inputs;
    const updateMask: string[] = [];
    const info: Record<string, unknown> = {};
    if (title) {
      info.title = title;
      updateMask.push('info.title');
    }
    if (description) {
      info.description = description;
      updateMask.push('info.description');
    }
    if (updateMask.length === 0) {
      throw new Error('Provide a new title or description to update.');
    }
    return formsPost(
      ctx.fetch,
      ctx.connection,
      `${FORMS}/forms/${encodeURIComponent(formId)}:batchUpdate`,
      { requests: [{ updateFormInfo: { info, updateMask: updateMask.join(',') } }] },
      'update form info',
    );
  },
});

export const formsDeleteItem = defineUnit({
  key: 'forms_delete_item',
  displayName: 'Delete Form Question',
  description: 'Delete a question or section from a Google Form by its item index.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    formId: z.string().meta({ title: 'Form' }),
    itemIndex: z
      .number()
      .int()
      .min(0)
      .meta({
        title: 'Question Position',
        description: '0-based index of the question to delete (0 = first question)',
      }),
  }),
  outputs: z.unknown(),
  loadOptions: { formId: loadForms },
  run: async (ctx) => {
    const { formId, itemIndex } = ctx.inputs;
    return formsPost(
      ctx.fetch,
      ctx.connection,
      `${FORMS}/forms/${encodeURIComponent(formId)}:batchUpdate`,
      { requests: [{ deleteItem: { location: { index: itemIndex } } }] },
      'delete question',
    );
  },
});

export const googleFormsUnits = [
  formsGetForm,
  formsListResponses,
  formsGetResponse,
  formsCreateForm,
  formsAddQuestion,
  formsUpdateFormInfo,
  formsDeleteItem,
] as const;
