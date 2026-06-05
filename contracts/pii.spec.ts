import { describe, it } from 'vitest';

// PII REDACTION — z.string().describe('PII:...') is honoured everywhere.
describe.skip('pii — audit log redacts PII; GDPR export does not', () => {
  it('PII-marked output field is <redacted:...> in audit_events', () => {});
  it('PII-marked output field is present in GDPR export', () => {});
});
