import { describe, expect, it } from 'vitest';
import { LoginLimiter } from './login-limiter.js';

const MIN = 60_000;

describe('LoginLimiter', () => {
  it('locks an account after too many failures, even for later attempts', () => {
    const l = new LoginLimiter(3, 15 * MIN);
    const t = 1_000_000;
    expect(l.fail('a@x.com', t)).toBe(false);
    expect(l.fail('a@x.com', t + 1)).toBe(false);
    expect(() => l.check('a@x.com', t + 2)).not.toThrow();
    expect(l.fail('a@x.com', t + 3)).toBe(true); // the third failure locks
    expect(() => l.check('a@x.com', t + 4)).toThrow(/Try again in 15 minutes/);
    expect(() => l.check('a@x.com', t + 3 + 10 * MIN)).toThrow(
      /Try again in 5 minutes/,
    );
  });

  it('unlocks when the time is up, and counts other accounts separately', () => {
    const l = new LoginLimiter(2, 15 * MIN);
    l.fail('a@x.com', 0);
    l.fail('a@x.com', 1);
    expect(() => l.check('a@x.com', 2)).toThrow();
    expect(() => l.check('b@x.com', 2)).not.toThrow();
    expect(() => l.check('a@x.com', 15 * MIN + 2)).not.toThrow();
  });

  it('forgets old failures and clears them on success', () => {
    const l = new LoginLimiter(3, 15 * MIN);
    l.fail('a@x.com', 0);
    l.fail('a@x.com', 1);
    expect(l.fail('a@x.com', 16 * MIN)).toBe(false); // the window restarted, this is failure 1
    l.fail('b@x.com', 0);
    l.fail('b@x.com', 1);
    l.success('b@x.com');
    expect(l.fail('b@x.com', 2)).toBe(false);
    expect(() => l.check('b@x.com', 3)).not.toThrow();
  });
});
