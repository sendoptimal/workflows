/**
 * AWS units.
 *
 * Comprehend (NLP) — synchronous, single request/response, the "simple yet
 * useful" sweet spot. Docs: https://docs.aws.amazon.com/comprehend/latest/APIReference/
 *
 * Transcribe (speech-to-text) — asynchronous: start a job against an S3 audio
 * URI, then poll for completion and read the transcript URI. Exposed as two
 * units (start + get) so neither blocks a step waiting on a long job.
 * Docs: https://docs.aws.amazon.com/transcribe/latest/APIReference/
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { awsJson, regionInput } from './aws.js';

// ─── Comprehend ────────────────────────────────────────────────────────────

/** Comprehend's language codes (short, RFC-5646-ish) — distinct from Transcribe's locales. */
const COMPREHEND_LANGUAGES = [
  'en',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'ar',
  'hi',
  'ja',
  'ko',
  'zh',
  'zh-TW',
] as const;

const textInput = z.string().min(1).meta({
  title: 'Text',
  description: 'The UTF-8 text to analyze.',
});

const languageInput = z.enum(COMPREHEND_LANGUAGES).default('en').meta({
  title: 'Language',
  description: 'Language of the input text.',
});

function comprehendUnit(args: {
  key: string;
  displayName: string;
  description: string;
  /** Operation name appended to the Comprehend_20171127. target prefix. */
  op: string;
  needsLanguage: boolean;
}) {
  const inputs = args.needsLanguage
    ? z.object({ text: textInput, language_code: languageInput, region: regionInput })
    : z.object({ text: textInput, region: regionInput });
  return defineUnit<typeof inputs, z.ZodUnknown>({
    key: args.key,
    displayName: args.displayName,
    description: args.description,
    category: 'data',
    version: 1,
    auth: { type: 'sigv4', required: true },
    // Detect* are read-only/idempotent — safe to retry transient failures.
    retry: { maxAttempts: 3, backoffMs: 300 },
    inputs,
    outputs: z.unknown(),
    run: async (ctx) => {
      const payload: Record<string, unknown> = { Text: ctx.inputs.text };
      if (args.needsLanguage && 'language_code' in ctx.inputs) {
        payload.LanguageCode = ctx.inputs.language_code;
      }
      return await awsJson({
        fetch: ctx.fetch,
        connection: ctx.connection,
        service: 'comprehend',
        target: `Comprehend_20171127.${args.op}`,
        payload,
        region: ctx.inputs.region,
        provider: 'AWS Comprehend',
        action: args.displayName,
      });
    },
  });
}

export const detectSentiment = comprehendUnit({
  key: 'detect_sentiment',
  displayName: 'Detect Sentiment',
  description: 'Analyze text and return its sentiment (positive, negative, neutral, mixed).',
  op: 'DetectSentiment',
  needsLanguage: true,
});

export const detectEntities = comprehendUnit({
  key: 'detect_entities',
  displayName: 'Detect Entities',
  description: 'Extract named entities (people, places, organizations, dates, etc.) from text.',
  op: 'DetectEntities',
  needsLanguage: true,
});

export const detectKeyPhrases = comprehendUnit({
  key: 'detect_key_phrases',
  displayName: 'Detect Key Phrases',
  description: 'Extract the key phrases from text.',
  op: 'DetectKeyPhrases',
  needsLanguage: true,
});

export const detectPiiEntities = comprehendUnit({
  key: 'detect_pii_entities',
  displayName: 'Detect PII Entities',
  description: 'Locate personally identifiable information (PII) in text.',
  op: 'DetectPiiEntities',
  needsLanguage: true,
});

export const detectDominantLanguage = comprehendUnit({
  key: 'detect_dominant_language',
  displayName: 'Detect Dominant Language',
  description: 'Identify the dominant language of text (no language code needed; ≥20 chars).',
  op: 'DetectDominantLanguage',
  needsLanguage: false,
});

// ─── Transcribe ──────────────────────────────────────────────────────────────

export const startTranscriptionJob = defineUnit({
  key: 'start_transcription_job',
  displayName: 'Start Transcription Job',
  description: 'Start an async speech-to-text job for an audio/video file stored in S3.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  inputs: z.object({
    job_name: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[0-9a-zA-Z._-]+$/, 'Use only letters, numbers, and . _ -')
      .meta({
        title: 'Job Name',
        description: 'A unique name for this transcription job (letters, numbers, . _ - only).',
      }),
    media_uri: z.string().min(1).meta({
      title: 'Media S3 URI',
      description: 'S3 URI of the audio/video file, e.g. s3://my-bucket/audio.mp3.',
    }),
    language_code: z.string().default('en-US').meta({
      title: 'Language',
      description: 'BCP-47 locale of the audio, e.g. en-US, es-ES, fr-FR, hi-IN. ',
    }),
    media_format: z
      .enum(['mp3', 'mp4', 'wav', 'flac', 'ogg', 'amr', 'webm', 'm4a'])
      .optional()
      .meta({ title: 'Media Format', description: 'Optional — inferred if omitted.' }),
    output_bucket: z
      .string()
      .optional()
      .meta({
        title: 'Output Bucket',
        description:
          'Optional S3 bucket name (no s3:// prefix) to store the transcript. ' +
          'If omitted, AWS stores it in a service bucket and returns a URI.',
      }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = {
      TranscriptionJobName: ctx.inputs.job_name,
      Media: { MediaFileUri: ctx.inputs.media_uri },
      LanguageCode: ctx.inputs.language_code,
    };
    if (ctx.inputs.media_format) payload.MediaFormat = ctx.inputs.media_format;
    if (ctx.inputs.output_bucket) payload.OutputBucketName = ctx.inputs.output_bucket;
    return await awsJson({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'transcribe',
      target: 'Transcribe.StartTranscriptionJob',
      payload,
      region: ctx.inputs.region,
      provider: 'AWS Transcribe',
      action: 'start transcription job',
    });
  },
});

export const getTranscriptionJob = defineUnit({
  key: 'get_transcription_job',
  displayName: 'Get Transcription Job',
  description: "Fetch a transcription job's status and, when COMPLETED, the transcript file URI.",
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  // Read-only status poll — safe to retry.
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    job_name: z.string().min(1).meta({
      title: 'Job Name',
      description: 'The name of the transcription job to look up.',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    return await awsJson({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'transcribe',
      target: 'Transcribe.GetTranscriptionJob',
      payload: { TranscriptionJobName: ctx.inputs.job_name },
      region: ctx.inputs.region,
      provider: 'AWS Transcribe',
      action: 'get transcription job',
    });
  },
});

export const awsUnits = [
  detectSentiment,
  detectEntities,
  detectKeyPhrases,
  detectPiiEntities,
  detectDominantLanguage,
  startTranscriptionJob,
  getTranscriptionJob,
] as const;
