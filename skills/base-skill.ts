import { type ZodSchema } from 'zod';
import type { Client } from '@hubspot/api-client';
import type { AuditLogger } from '../audit/logger.js';
import type PQueue from 'p-queue';

// ─── Skill Metadata ─────────────────────────────────────────────────────────

export interface SkillMetadata {
  name: string;
  description: string;
  hub: 'crm' | 'marketing' | 'sales' | 'service' | 'cms' | 'operations' | 'strategy';
  requiredScopes: string[];
  requiresApproval: boolean;
  destructive: boolean;
  riskLevel: 'low' | 'medium' | 'high';
}

// ─── Skill Result ───────────────────────────────────────────────────────────

export interface SkillResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
  };
  metadata: {
    executionTimeMs: number;
    hubspotRequestCount: number;
  };
}

// ─── Skill Context (injected at execution time) ─────────────────────────────

export interface SkillContext {
  hubspotClient: Client;
  auditLogger: AuditLogger;
  user: string;
  rateLimiter: PQueue;
}

// ─── Abstract Base Skill ────────────────────────────────────────────────────

export abstract class BaseSkill<TInput = unknown, TOutput = unknown> {
  abstract readonly meta: SkillMetadata;
  abstract readonly inputSchema: ZodSchema<TInput>;
  abstract readonly outputSchema: ZodSchema<TOutput>;

  abstract execute(input: TInput, context: SkillContext): Promise<SkillResult<TOutput>>;

  get name(): string {
    return this.meta.name;
  }

  get description(): string {
    return this.meta.description;
  }

  get requiresApproval(): boolean {
    return this.meta.requiresApproval;
  }

  /** Helper to build a success result with timing metadata. */
  protected success(data: TOutput, start: number, requestCount: number): SkillResult<TOutput> {
    return {
      success: true,
      data,
      metadata: {
        executionTimeMs: Date.now() - start,
        hubspotRequestCount: requestCount,
      },
    };
  }

  /** Helper to build an error result with timing metadata. */
  protected fail(
    code: string,
    message: string,
    retryable: boolean,
    start: number,
    requestCount: number
  ): SkillResult<TOutput> {
    return {
      success: false,
      error: { code, message, retryable },
      metadata: {
        executionTimeMs: Date.now() - start,
        hubspotRequestCount: requestCount,
      },
    };
  }
}
