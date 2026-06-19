/**
 * Fathom read actions. All GETs against the Fathom REST API with the OAuth
 * user token; responses route through `assertOk`.
 * Docs: https://developers.fathom.ai/api-reference/
 */
import { z } from 'zod';
import { assertOk, defineUnit } from '@ncb/sdk';
import { FATHOM_API, fhHeaders } from './fathom.js';

export const listMeetings = defineUnit({
  key: 'list_meetings',
  displayName: 'List Meetings',
  description: 'List recorded meetings, optionally including transcript/summary/action items.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    meeting_type: z.string().optional().meta({
      title: 'Meeting Type',
      description: 'Filter to a specific meeting type name.',
    }),
    created_after: z.string().optional().meta({
      title: 'Created After',
      description: 'Only meetings created after this time (ISO 8601).',
    }),
    created_before: z.string().optional().meta({
      title: 'Created Before',
      description: 'Only meetings created before this time (ISO 8601).',
    }),
    include_transcript: z.boolean().default(false).meta({
      title: 'Include Transcript',
      description: 'Include the full transcript (heavier request).',
    }),
    include_summary: z.boolean().default(false).meta({
      title: 'Include Summary',
      description: 'Include the AI summary (heavier request).',
    }),
    include_action_items: z.boolean().default(false).meta({
      title: 'Include Action Items',
      description: 'Include detected action items.',
    }),
    include_highlights: z.boolean().default(false).meta({
      title: 'Include Highlights',
      description: 'Include meeting highlights.',
    }),
    include_crm_matches: z.boolean().default(false).meta({
      title: 'Include CRM Matches',
      description: 'Include matched CRM contacts/companies/deals.',
    }),
    cursor: z.string().optional().meta({
      title: 'Cursor',
      description: 'Pagination cursor from a previous response (next_cursor).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams();
    if (ctx.inputs.meeting_type) params.set('meeting_type', ctx.inputs.meeting_type);
    if (ctx.inputs.created_after) params.set('created_after', ctx.inputs.created_after);
    if (ctx.inputs.created_before) params.set('created_before', ctx.inputs.created_before);
    if (ctx.inputs.include_transcript) params.set('include_transcript', 'true');
    if (ctx.inputs.include_summary) params.set('include_summary', 'true');
    if (ctx.inputs.include_action_items) params.set('include_action_items', 'true');
    if (ctx.inputs.include_highlights) params.set('include_highlights', 'true');
    if (ctx.inputs.include_crm_matches) params.set('include_crm_matches', 'true');
    if (ctx.inputs.cursor) params.set('cursor', ctx.inputs.cursor);
    const qs = params.toString();
    const res = await ctx.fetch(`${FATHOM_API}/meetings${qs ? `?${qs}` : ''}`, {
      headers: fhHeaders(ctx.connection),
    });
    await assertOk(res, { provider: 'Fathom', action: 'list meetings' });
    return await res.json();
  },
});

export const listMeetingTypes = defineUnit({
  key: 'list_meeting_types',
  displayName: 'List Meeting Types',
  description: 'List the available meeting types.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    cursor: z.string().optional().meta({
      title: 'Cursor',
      description: 'Pagination cursor from a previous response.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const qs = ctx.inputs.cursor ? `?cursor=${encodeURIComponent(ctx.inputs.cursor)}` : '';
    const res = await ctx.fetch(`${FATHOM_API}/meeting_types${qs}`, {
      headers: fhHeaders(ctx.connection),
    });
    await assertOk(res, { provider: 'Fathom', action: 'list meeting types' });
    return await res.json();
  },
});

export const getTranscript = defineUnit({
  key: 'get_transcript',
  displayName: 'Get Transcript',
  description: 'Get the transcript for a recording.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    recording_id: z.number().int().positive().meta({
      title: 'Recording ID',
      description: 'The numeric recording ID (e.g. from a meeting or the trigger payload).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${FATHOM_API}/recordings/${String(ctx.inputs.recording_id)}/transcript`,
      { headers: fhHeaders(ctx.connection) },
    );
    await assertOk(res, { provider: 'Fathom', action: 'get transcript' });
    return await res.json();
  },
});

export const getSummary = defineUnit({
  key: 'get_summary',
  displayName: 'Get Summary',
  description: 'Get the AI summary for a recording.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    recording_id: z.number().int().positive().meta({
      title: 'Recording ID',
      description: 'The numeric recording ID.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${FATHOM_API}/recordings/${String(ctx.inputs.recording_id)}/summary`,
      { headers: fhHeaders(ctx.connection) },
    );
    await assertOk(res, { provider: 'Fathom', action: 'get summary' });
    return await res.json();
  },
});

export const listTeams = defineUnit({
  key: 'list_teams',
  displayName: 'List Teams',
  description: 'List the teams in your Fathom workspace.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    cursor: z.string().optional().meta({
      title: 'Cursor',
      description: 'Pagination cursor from a previous response.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const qs = ctx.inputs.cursor ? `?cursor=${encodeURIComponent(ctx.inputs.cursor)}` : '';
    const res = await ctx.fetch(`${FATHOM_API}/teams${qs}`, { headers: fhHeaders(ctx.connection) });
    await assertOk(res, { provider: 'Fathom', action: 'list teams' });
    return await res.json();
  },
});

export const listTeamMembers = defineUnit({
  key: 'list_team_members',
  displayName: 'List Team Members',
  description: 'List members of your Fathom workspace, optionally filtered by team.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    team: z.string().optional().meta({
      title: 'Team',
      description: 'Filter to a specific team name.',
    }),
    cursor: z.string().optional().meta({
      title: 'Cursor',
      description: 'Pagination cursor from a previous response.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams();
    if (ctx.inputs.team) params.set('team', ctx.inputs.team);
    if (ctx.inputs.cursor) params.set('cursor', ctx.inputs.cursor);
    const qs = params.toString();
    const res = await ctx.fetch(`${FATHOM_API}/team_members${qs ? `?${qs}` : ''}`, {
      headers: fhHeaders(ctx.connection),
    });
    await assertOk(res, { provider: 'Fathom', action: 'list team members' });
    return await res.json();
  },
});

export const fathomUnits = [
  listMeetings,
  listMeetingTypes,
  getTranscript,
  getSummary,
  listTeams,
  listTeamMembers,
] as const;
