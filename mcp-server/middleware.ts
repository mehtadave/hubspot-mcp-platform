import PQueue from 'p-queue';
import pRetry from 'p-retry';
import { ZodError, type ZodSchema } from 'zod';

// ─── Rate Limiter ───────────────────────────────────────────────────────────

export function createRateLimiter(perSecond: number): PQueue {
  return new PQueue({
    intervalCap: perSecond,
    interval: 1000,
    carryoverConcurrencyCount: true,
  });
}

// ─── Retry with Backoff ─────────────────────────────────────────────────────

export async function withRetry<T>(fn: () => Promise<T>, label = 'operation'): Promise<T> {
  return pRetry(fn, {
    retries: 5,
    minTimeout: 1000,
    maxTimeout: 30_000,
    factor: 2,
    randomize: true,
    onFailedAttempt: (error) => {
      console.warn(
        `[retry] ${label}: attempt ${error.attemptNumber} failed. ` +
        `${error.retriesLeft} retries left.`
      );
    },
  });
}

// ─── Request Validation ─────────────────────────────────────────────────────

export interface ValidationResult {
  valid: boolean;
  data?: unknown;
  error?: string;
}

export function validateInput<T>(schema: ZodSchema<T>, input: unknown): ValidationResult {
  try {
    const data = schema.parse(input);
    return { valid: true, data };
  } catch (err) {
    if (err instanceof ZodError) {
      const messages = err.issues.map(
        (i) => `${i.path.join('.')}: ${i.message}`
      );
      return { valid: false, error: `Validation failed: ${messages.join('; ')}` };
    }
    return { valid: false, error: 'Unknown validation error' };
  }
}

// ─── Error Formatting ───────────────────────────────────────────────────────

export interface SkillError {
  code: string;
  message: string;
  retryable: boolean;
  details?: unknown;
}

export function formatError(error: unknown): SkillError {
  if (error instanceof Error) {
    const msg = error.message;
    if (msg.includes('429') || msg.includes('RATE_LIMIT')) {
      return { code: 'HUBSPOT_RATE_LIMIT', message: msg, retryable: true };
    }
    if (msg.includes('401') || msg.includes('UNAUTHORIZED')) {
      return { code: 'AUTH_EXPIRED', message: 'HubSpot authentication expired. Re-authenticate.', retryable: false };
    }
    if (msg.includes('403') || msg.includes('FORBIDDEN')) {
      return { code: 'INSUFFICIENT_SCOPE', message: 'Missing required HubSpot OAuth scope.', retryable: false };
    }
    return { code: 'HUBSPOT_API_ERROR', message: msg, retryable: false };
  }
  return { code: 'UNKNOWN_ERROR', message: String(error), retryable: false };
}

// ─── Sanitization ───────────────────────────────────────────────────────────

/** Strip control characters and trim whitespace from string inputs. */
export function sanitizeString(input: string, maxLength = 10_000): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, maxLength);
}
