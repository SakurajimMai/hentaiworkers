/**
 * Bounded in-process auth rate limiter (login / register / password reset / manga publish).
 * Suitable for single-instance or best-effort multi-instance protection.
 * Does not replace edge WAF / reverse-proxy limits.
 */

export type AuthRateLimitAction =
  | 'login'
  | 'register'
  | 'password_reset'
  | 'verify_email'
  | 'resend_verification'
  | 'manga_publish';

export type AuthRateLimitDecision = Readonly<{
  allowed: boolean;
  retryAfterSeconds: number;
}>;

type Bucket = {
  count: number;
  windowStartedAt: number;
  expiresAt: number;
};

export type AuthRateLimitOptions = Readonly<{
  /** Max attempts per window (default 10). */
  maxAttempts?: number;
  /** Window length in ms (default 15 minutes). */
  windowMs?: number;
  /** Maximum tracked buckets before sweeping expired entries and evicting oldest LRU (default 10,000). */
  maxEntries?: number;
  /** Optional clock for tests. */
  now?: () => number;
}>;

export const VERIFICATION_RESEND_SECONDS = 120;
export const DEFAULT_AUTH_RATE_LIMIT_MAX_ENTRIES = 10_000;

const DEFAULT_MAX = 10;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const SWEEP_INTERVAL_WRITES = 256;

function clampKeySegment(raw: string, maxLength: number): string {
  return raw.length > maxLength ? raw.slice(0, maxLength) : raw;
}

export class AuthRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private writesSinceSweep = 0;

  constructor(options: AuthRateLimitOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX;
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? DEFAULT_AUTH_RATE_LIMIT_MAX_ENTRIES));
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.buckets.size;
  }

  private sweepExpired(now: number): void {
    this.writesSinceSweep = 0;
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.expiresAt) {
        this.buckets.delete(key);
      }
    }
  }

  private setBucket(key: string, bucket: Bucket, now: number): void {
    if (this.buckets.has(key)) {
      this.buckets.delete(key);
      this.buckets.set(key, bucket);
      return;
    }

    this.writesSinceSweep += 1;
    if (this.writesSinceSweep >= SWEEP_INTERVAL_WRITES || this.buckets.size >= this.maxEntries) {
      this.sweepExpired(now);
    }
    while (this.buckets.size >= this.maxEntries) {
      const oldestKey = this.buckets.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
    this.buckets.set(key, bucket);
  }

  /**
   * Non-mutating check of whether an action + subject is currently blocked.
   */
  isRateLimited(action: AuthRateLimitAction, subject: string): AuthRateLimitDecision {
    const key = `${action}:${clampKeySegment(subject || 'anonymous', 256)}`;
    const now = this.now();
    const bucket = this.buckets.get(key);
    if (!bucket || now >= bucket.expiresAt) {
      if (bucket) this.buckets.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (bucket.count >= this.maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /**
   * Check and consume one attempt for the given action + subject key.
   */
  consume(action: AuthRateLimitAction, subject: string): AuthRateLimitDecision {
    const key = `${action}:${clampKeySegment(subject || 'anonymous', 256)}`;
    const now = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket || now >= bucket.expiresAt) {
      bucket = { count: 0, windowStartedAt: now, expiresAt: now + this.windowMs };
      this.setBucket(key, bucket, now);
    } else {
      this.setBucket(key, bucket, now);
    }
    if (bucket.count >= this.maxAttempts) {
      const retryAfterMs = bucket.expiresAt - now;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  verificationRetryAfter(email: string): number {
    const normalized = clampKeySegment(email.trim().toLowerCase(), 128);
    const key = `verification_send:${normalized}`;
    const now = this.now();
    const bucket = this.buckets.get(key);
    if (!bucket) return 0;
    if (now >= bucket.expiresAt) {
      this.buckets.delete(key);
      return 0;
    }
    return Math.max(0, Math.ceil((bucket.expiresAt - now) / 1000));
  }

  consumeVerificationSend(email: string): AuthRateLimitDecision {
    const retryAfterSeconds = this.verificationRetryAfter(email);
    if (retryAfterSeconds) return { allowed: false, retryAfterSeconds };
    const normalized = clampKeySegment(email.trim().toLowerCase(), 128);
    const now = this.now();
    this.setBucket(
      `verification_send:${normalized}`,
      {
        count: 1,
        windowStartedAt: now,
        expiresAt: now + VERIFICATION_RESEND_SECONDS * 1000,
      },
      now,
    );
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** Test helper: clear all buckets. */
  reset(): void {
    this.buckets.clear();
    this.writesSinceSweep = 0;
  }
}

let shared: AuthRateLimiter | undefined;

export function getAuthRateLimiter(): AuthRateLimiter {
  if (!shared) shared = new AuthRateLimiter();
  return shared;
}

export function setAuthRateLimiterForTests(limiter: AuthRateLimiter | undefined): void {
  shared = limiter;
}

export function authRateLimitSubject(
  remoteIp: string | null | undefined,
  emailOrUsername: string | null | undefined,
): string {
  const ip = clampKeySegment((remoteIp || 'unknown').trim() || 'unknown', 64);
  const id = clampKeySegment((emailOrUsername || '').trim().toLowerCase() || 'anon', 128);
  return `${ip}|${id}`;
}
