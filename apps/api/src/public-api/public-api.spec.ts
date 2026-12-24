import { RateLimiter } from './rate-limit.js';
import { signWebhook, verifyWebhook } from './webhook.js';

describe('webhook signatures', () => {
  const body = '{"event":"run.completed"}';
  it('verifies a genuine delivery and rejects tampering, a wrong secret and old timestamps', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signWebhook('whsec_abc', ts, body);
    expect(verifyWebhook('whsec_abc', ts, body, sig)).toBe(true);
    expect(verifyWebhook('whsec_abc', ts, body + ' ', sig)).toBe(false);
    expect(verifyWebhook('whsec_other', ts, body, sig)).toBe(false);
    expect(verifyWebhook('whsec_abc', ts, body, 'v1=00')).toBe(false);
    const old = String(Math.floor(Date.now() / 1000) - 3600);
    expect(
      verifyWebhook(
        'whsec_abc',
        old,
        body,
        signWebhook('whsec_abc', old, body),
      ),
    ).toBe(false);
  });
});

describe('rate limiter', () => {
  it('allows up to the maximum per window, then says how long to wait', () => {
    const l = new RateLimiter(3, 60_000);
    expect([l.take('k', 0), l.take('k', 1), l.take('k', 2)]).toEqual([0, 0, 0]);
    expect(l.take('k', 3)).toBe(60);
    expect(l.take('other', 3)).toBe(0);
    expect(l.take('k', 60_001)).toBe(0); // the first hit has left the window
  });
});
