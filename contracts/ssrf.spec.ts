import { describe, it } from 'vitest';

// SSRF — HTTP unit blocks private/metadata ranges by default.
describe.skip('ssrf — HTTP unit refuses RFC1918 / link-local / AWS metadata IPs', () => {
  it('blocks 10.0.0.0/8, 172.16/12, 192.168/16, 169.254/16, 127.0.0.1', () => {});
  it('blocks 169.254.169.254 (AWS instance metadata) explicitly', () => {});
  it('allowlist override only via connection config + writes an audit_event', () => {});
});
