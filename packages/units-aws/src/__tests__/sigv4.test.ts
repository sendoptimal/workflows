import { describe, it, expect } from 'vitest';
import { signRequest } from '../sigv4.js';

/**
 * AWS "Signature Version 4 Test Suite" — `get-vanilla` case. These fixed inputs
 * have a published, stable expected signature, so this locks our signer against
 * AWS's reference implementation.
 *   https://docs.aws.amazon.com/general/latest/gr/sigv4-create-canonical-request.html
 */
describe('SigV4 signRequest() — AWS get-vanilla test vector', () => {
  const credentials = {
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  };

  it('produces the canonical Authorization header', () => {
    const headers = signRequest({
      method: 'GET',
      host: 'example.amazonaws.com',
      path: '/',
      query: '',
      body: '',
      region: 'us-east-1',
      service: 'service',
      credentials,
      amzDate: '20150830T123600Z',
    });

    expect(headers['X-Amz-Date']).toBe('20150830T123600Z');
    expect(headers.Authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
        'SignedHeaders=host;x-amz-date, ' +
        'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    );
  });

  it('signs extra headers (content-type, x-amz-target) into SignedHeaders', () => {
    const headers = signRequest({
      method: 'POST',
      host: 'comprehend.us-east-1.amazonaws.com',
      body: JSON.stringify({ Text: 'hello', LanguageCode: 'en' }),
      region: 'us-east-1',
      service: 'comprehend',
      credentials,
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': 'Comprehend_20171127.DetectSentiment',
      },
      amzDate: '20150830T123600Z',
    });
    const auth = headers.Authorization;
    expect(auth).toContain('SignedHeaders=content-type;host;x-amz-date;x-amz-target');
    expect(auth).toContain('/us-east-1/comprehend/aws4_request');
  });

  it('includes X-Amz-Security-Token for temporary credentials', () => {
    const headers = signRequest({
      method: 'GET',
      host: 'example.amazonaws.com',
      region: 'us-east-1',
      service: 'service',
      credentials: { ...credentials, sessionToken: 'FwoGZXIvYXdzEL:::token' },
      amzDate: '20150830T123600Z',
    });
    expect(headers['X-Amz-Security-Token']).toBe('FwoGZXIvYXdzEL:::token');
    // The token must also be part of the signed header set.
    expect(headers.Authorization).toContain('host;x-amz-date;x-amz-security-token');
  });
});
