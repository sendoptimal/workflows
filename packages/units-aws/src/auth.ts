import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * AWS SigV4 credentials. The platform stores these as a `sigv4` connection
 * (kind already supported end-to-end); units read the fields with
 * `requireConnectionField`/`getConnectionField` and sign each request in-pack
 * (see sigv4.ts). One connection is scoped to one region.
 *
 * Use an IAM user / role access key with least-privilege policies:
 *   - Comprehend: `comprehend:Detect*`
 *   - Transcribe: `transcribe:StartTranscriptionJob`, `transcribe:GetTranscriptionJob`
 *     (+ S3 read on the input bucket / write on the output bucket).
 * Docs: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html
 */
export const awsSigv4 = defineAuthScheme({
  key: 'sigv4',
  displayName: 'AWS Access Key (SigV4)',
  type: 'sigv4',
  description:
    'Enter an AWS IAM access key. Requests are signed with Signature Version 4. ' +
    'Grant least-privilege permissions for the AWS services you use.',
  fields: z.object({
    accessKeyId: z.string().min(16).meta({
      title: 'Access Key ID',
      description: 'Your AWS access key ID (e.g. AKIA…).',
    }),
    secretAccessKey: z.string().min(1).meta({
      title: 'Secret Access Key',
      description: 'Your AWS secret access key.',
      writeOnly: true,
    }),
    region: z.string().min(1).default('us-east-1').meta({
      title: 'Region',
      description: 'AWS region for this connection, e.g. us-east-1. Services are region-scoped.',
    }),
    sessionToken: z.string().optional().meta({
      title: 'Session Token',
      description: 'Optional — only for temporary (STS) credentials.',
      writeOnly: true,
    }),
  }),
});
