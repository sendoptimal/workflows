/**
 * Shared Google Forms helpers used by units and the trigger.
 *
 * The Forms API returns a response's answers as a map keyed by opaque
 * questionId. `mapResponse` joins that against the form's question titles (from
 * forms.get) so downstream steps see `{{ fields.Email }}` instead of
 * `{{ answers.7a9f3c.textAnswers.answers.0.value }}`.
 */
import { assertOk, getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem, SafeFetch } from '@ncb/sdk';

export const FORMS = 'https://forms.googleapis.com/v1';
export const DRIVE = 'https://www.googleapis.com/drive/v3';

export function authHeader(connection: unknown): Record<string, string> {
  return { Authorization: `Bearer ${getAccessToken(connection)}` };
}
export function jsonHeader(connection: unknown): Record<string, string> {
  return { ...authHeader(connection), 'Content-Type': 'application/json' };
}

export async function formsGet<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  action: string,
): Promise<T> {
  const res = await fetch(url, { headers: authHeader(connection) });
  await assertOk(res, { provider: 'Google Forms', action });
  return res.json<T>();
}

export async function formsPost<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  body: unknown,
  action: string,
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: jsonHeader(connection),
    body: JSON.stringify(body),
  });
  await assertOk(res, { provider: 'Google Forms', action });
  return res.json<T>();
}

/** Lists the user's Google Forms via Drive (needs the drive.metadata.readonly scope). */
export async function loadForms(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const params = new URLSearchParams({
    q: "mimeType='application/vnd.google-apps.form' and trashed=false",
    fields: 'files(id,name)',
    pageSize: '100',
    orderBy: 'modifiedTime desc',
  });
  const body = await formsGet<{ files?: { id: string; name: string }[] }>(
    ctx.fetch,
    ctx.connection,
    `${DRIVE}/files?${params.toString()}`,
    'list forms',
  );
  return (body.files ?? []).map((f) => ({ label: f.name, value: f.id }));
}

interface FormItem {
  title?: string;
  questionItem?: { question?: { questionId?: string } };
}

/** Build a questionId → question-title map from forms.get. */
export async function fetchQuestionTitles(
  fetch: SafeFetch,
  connection: unknown,
  formId: string,
): Promise<Map<string, string>> {
  const form = await formsGet<{ items?: FormItem[] }>(
    fetch,
    connection,
    `${FORMS}/forms/${encodeURIComponent(formId)}`,
    'get form',
  );
  const map = new Map<string, string>();
  for (const item of form.items ?? []) {
    const qid = item.questionItem?.question?.questionId;
    if (qid && item.title) map.set(qid, item.title);
  }
  return map;
}

interface RawAnswer {
  textAnswers?: { answers?: { value?: string }[] };
}
interface RawResponse {
  responseId?: string;
  createTime?: string;
  lastSubmittedTime?: string;
  respondentEmail?: string;
  totalScore?: number;
  answers?: Record<string, RawAnswer>;
}

/** Flatten a Forms response into named `fields` (by question title) + metadata. */
export function mapResponse(
  raw: RawResponse,
  titles: Map<string, string>,
): Record<string, unknown> {
  const fields: Record<string, string> = {};
  for (const [qid, answer] of Object.entries(raw.answers ?? {})) {
    const title = titles.get(qid) ?? qid;
    const values = answer.textAnswers?.answers ?? [];
    fields[title] = values
      .map((a) => a.value ?? '')
      .filter(Boolean)
      .join(', ');
  }
  return {
    responseId: raw.responseId,
    createTime: raw.createTime,
    lastSubmittedTime: raw.lastSubmittedTime,
    respondentEmail: raw.respondentEmail,
    totalScore: raw.totalScore,
    fields,
    raw,
  };
}
