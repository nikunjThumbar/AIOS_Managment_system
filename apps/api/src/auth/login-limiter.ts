import { HttpException, HttpStatus } from '@nestjs/common';

interface Entry {
  failures: number;
  windowStart: number;
  lockedUntil: number;
}

/**
 * Stops password guessing: after too many failed attempts for one account the account is locked
 * for a while, even for the right password. It counts per account (email) rather than per IP,
 * because behind a proxy or tunnel every visitor can look like the same address.
 * Counters live in memory, so a restart clears them.
 */
export class LoginLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxFailures = Number(process.env.LOGIN_MAX_FAILURES) || 8,
    private readonly windowMs = 15 * 60_000,
  ) {}

  /** Throws 429 while the account is locked. */
  check(key: string, now = Date.now()) {
    this.prune(now);
    const e = this.entries.get(key);
    if (e && e.lockedUntil > now) {
      const minutes = Math.max(1, Math.ceil((e.lockedUntil - now) / 60_000));
      throw new HttpException(
        `Too many failed attempts. Try again in ${minutes} minute${minutes > 1 ? 's' : ''}.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Records a failure. Returns true when this failure locked the account. */
  fail(key: string, now = Date.now()) {
    let e = this.entries.get(key);
    if (!e || now - e.windowStart > this.windowMs) {
      e = { failures: 0, windowStart: now, lockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.failures++;
    if (e.failures >= this.maxFailures) {
      e.lockedUntil = now + this.windowMs;
      return true;
    }
    return false;
  }

  /** A correct password (or an admin reset) clears the counter. */
  success(key: string) {
    this.entries.delete(key);
  }

  private prune(now: number) {
    for (const [k, e] of this.entries)
      if (e.lockedUntil <= now && now - e.windowStart > this.windowMs)
        this.entries.delete(k);
  }
}

export const loginLimiter = new LoginLimiter();
