/**
 * AWS AI/ML actions that share the Comprehend-style AWS JSON 1.1 transport:
 *   - Translate    — translate text between languages
 *   - Rekognition  — detect labels / text / moderation in an S3 image
 *   - Textract     — OCR (detect text) from an S3 document
 *
 * Docs:
 *   https://docs.aws.amazon.com/translate/latest/APIReference/API_TranslateText.html
 *   https://docs.aws.amazon.com/rekognition/latest/APIReference/
 *   https://docs.aws.amazon.com/textract/latest/dg/API_DetectDocumentText.html
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { awsJson, regionInput } from './aws.js';

// ─── Translate ────────────────────────────────────────────────────────────────

export const translateText = defineUnit({
  key: 'translate_text',
  displayName: 'Translate Text',
  description: 'Translate text from one language to another (source can be auto-detected).',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    text: z.string().min(1).max(10000).meta({
      title: 'Text',
      description: 'The text to translate (UTF-8, up to 10,000 bytes).',
    }),
    source_language_code: z.string().default('auto').meta({
      title: 'Source Language',
      description: 'Source language code (e.g. en, es) or "auto" to detect it.',
    }),
    target_language_code: z.string().min(2).meta({
      title: 'Target Language',
      description: 'Target language code, e.g. es, fr, de, ja.',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    return await awsJson({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'translate',
      target: 'AWSShineFrontendService_20170701.TranslateText',
      payload: {
        Text: ctx.inputs.text,
        SourceLanguageCode: ctx.inputs.source_language_code,
        TargetLanguageCode: ctx.inputs.target_language_code,
      },
      region: ctx.inputs.region,
      provider: 'AWS Translate',
      action: 'translate text',
    });
  },
});

// ─── Rekognition (image in S3) ───────────────────────────────────────────────

const s3ImageInputs = {
  s3_bucket: z.string().min(1).meta({
    title: 'S3 Bucket',
    description: 'Name of the S3 bucket holding the image.',
  }),
  s3_key: z.string().min(1).meta({
    title: 'S3 Object Key',
    description: 'Key (path) of the image object, e.g. photos/cat.jpg.',
  }),
};

function rekImage(bucket: string, key: string): Record<string, unknown> {
  return { Image: { S3Object: { Bucket: bucket, Name: key } } };
}

export const detectLabels = defineUnit({
  key: 'rekognition_detect_labels',
  displayName: 'Rekognition: Detect Labels',
  description: 'Detect objects, scenes, and concepts in an image stored in S3.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    ...s3ImageInputs,
    max_labels: z.number().int().min(1).max(1000).optional().meta({
      title: 'Max Labels',
      description: 'Maximum number of labels to return.',
    }),
    min_confidence: z.number().min(0).max(100).optional().meta({
      title: 'Min Confidence',
      description: 'Only return labels at or above this confidence (0–100, default 55).',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = rekImage(ctx.inputs.s3_bucket, ctx.inputs.s3_key);
    if (ctx.inputs.max_labels !== undefined) payload.MaxLabels = ctx.inputs.max_labels;
    if (ctx.inputs.min_confidence !== undefined) payload.MinConfidence = ctx.inputs.min_confidence;
    return await awsJson({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'rekognition',
      target: 'RekognitionService.DetectLabels',
      payload,
      region: ctx.inputs.region,
      provider: 'AWS Rekognition',
      action: 'detect labels',
    });
  },
});

export const detectText = defineUnit({
  key: 'rekognition_detect_text',
  displayName: 'Rekognition: Detect Text',
  description: 'Detect text (words and lines) in an image stored in S3.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    ...s3ImageInputs,
    min_confidence: z.number().min(0).max(100).optional().meta({
      title: 'Min Confidence',
      description: 'Only return words at or above this confidence (0–100).',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = rekImage(ctx.inputs.s3_bucket, ctx.inputs.s3_key);
    // DetectText has no top-level MinConfidence — it lives under Filters.WordFilter.
    if (ctx.inputs.min_confidence !== undefined) {
      payload.Filters = { WordFilter: { MinConfidence: ctx.inputs.min_confidence } };
    }
    return await awsJson({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'rekognition',
      target: 'RekognitionService.DetectText',
      payload,
      region: ctx.inputs.region,
      provider: 'AWS Rekognition',
      action: 'detect text',
    });
  },
});

export const detectModerationLabels = defineUnit({
  key: 'rekognition_detect_moderation_labels',
  displayName: 'Rekognition: Detect Moderation Labels',
  description: 'Detect unsafe or inappropriate content in an image stored in S3.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    ...s3ImageInputs,
    min_confidence: z.number().min(0).max(100).optional().meta({
      title: 'Min Confidence',
      description: 'Only return labels at or above this confidence (0–100, default 50).',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = rekImage(ctx.inputs.s3_bucket, ctx.inputs.s3_key);
    if (ctx.inputs.min_confidence !== undefined) payload.MinConfidence = ctx.inputs.min_confidence;
    return await awsJson({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'rekognition',
      target: 'RekognitionService.DetectModerationLabels',
      payload,
      region: ctx.inputs.region,
      provider: 'AWS Rekognition',
      action: 'detect moderation labels',
    });
  },
});

// ─── Textract (document in S3) ───────────────────────────────────────────────

export const detectDocumentText = defineUnit({
  key: 'textract_detect_document_text',
  displayName: 'Textract: Detect Document Text',
  description: 'Extract printed and handwritten text (OCR) from a document image in S3.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    s3_bucket: z.string().min(1).meta({
      title: 'S3 Bucket',
      description: 'Name of the S3 bucket holding the document.',
    }),
    s3_key: z.string().min(1).meta({
      title: 'S3 Object Key',
      description: 'Key (path) of the document object, e.g. invoices/inv-1.png.',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    return await awsJson({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'textract',
      target: 'Textract.DetectDocumentText',
      payload: {
        Document: { S3Object: { Bucket: ctx.inputs.s3_bucket, Name: ctx.inputs.s3_key } },
      },
      region: ctx.inputs.region,
      provider: 'AWS Textract',
      action: 'detect document text',
    });
  },
});

export const mlUnits = [
  translateText,
  detectLabels,
  detectText,
  detectModerationLabels,
  detectDocumentText,
] as const;
