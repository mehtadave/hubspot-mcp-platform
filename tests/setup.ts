import { vi } from 'vitest';
import PQueue from 'p-queue';
import type { SkillContext } from '../skills/base-skill.js';
import type { AuditEntry } from '../audit/types.js';

// ─── Mock Audit Logger ──────────────────────────────────────────────────────

export function createMockAuditLogger() {
  const entries: AuditEntry[] = [];
  return {
    log: vi.fn(async (entry: Omit<AuditEntry, 'id' | 'timestamp' | 'hash' | 'previousHash'>) => {
      entries.push({ id: 'mock', timestamp: new Date().toISOString(), ...entry } as AuditEntry);
    }),
    flush: vi.fn(),
    getEntries: () => entries,
  };
}

// ─── Mock HubSpot Client ────────────────────────────────────────────────────

export function createMockHubSpotClient() {
  return {
    crm: {
      contacts: {
        basicApi: {
          create: vi.fn(async (input: any) => ({
            id: 'mock-contact-123', properties: input.properties,
            createdAt: new Date(), updatedAt: new Date(),
          })),
          update: vi.fn(async (id: string, input: any) => ({
            id, properties: input.properties,
            createdAt: new Date(), updatedAt: new Date(),
          })),
          getPage: vi.fn(async () => ({ results: [], paging: null })),
        },
        searchApi: {
          doSearch: vi.fn(async () => ({ total: 0, results: [], paging: null })),
        },
      },
      companies: {
        basicApi: {
          create: vi.fn(async (input: any) => ({
            id: 'mock-company-123', properties: input.properties,
            createdAt: new Date(), updatedAt: new Date(),
          })),
        },
      },
      deals: {
        basicApi: {
          create: vi.fn(async (input: any) => ({
            id: 'mock-deal-123', properties: input.properties,
            createdAt: new Date(), updatedAt: new Date(),
          })),
          update: vi.fn(async (id: string, input: any) => ({
            id, properties: input.properties,
            createdAt: new Date(), updatedAt: new Date(),
          })),
        },
        searchApi: {
          doSearch: vi.fn(async () => ({ total: 0, results: [], paging: null })),
        },
      },
      tickets: {
        basicApi: {
          create: vi.fn(async (input: any) => ({
            id: 'mock-ticket-123', properties: input.properties,
            createdAt: new Date(), updatedAt: new Date(),
          })),
          update: vi.fn(async (id: string, input: any) => ({
            id, properties: input.properties,
            createdAt: new Date(), updatedAt: new Date(),
          })),
        },
      },
      properties: {
        coreApi: {
          getAll: vi.fn(async () => ({
            results: [
              { name: 'email', type: 'string', label: 'Email', options: [] },
              { name: 'firstname', type: 'string', label: 'First Name', options: [] },
              { name: 'lastname', type: 'string', label: 'Last Name', options: [] },
              { name: 'phone', type: 'string', label: 'Phone', options: [] },
              { name: 'company', type: 'string', label: 'Company', options: [] },
            ],
          })),
        },
      },
      pipelines: {
        pipelinesApi: {
          create: vi.fn(async (_type: string, input: any) => ({
            id: 'mock-pipeline-123', label: input.label, stages: input.stages || [],
          })),
          getById: vi.fn(async () => ({
            id: 'mock-pipeline-123', label: 'Default', stages: [
              { id: 'stage-1', label: 'New', metadata: { probability: '0.2' } },
              { id: 'stage-2', label: 'Closed Won', metadata: { probability: '1.0' } },
            ],
          })),
        },
      },
      associations: {
        v4: {
          basicApi: { create: vi.fn(async () => ({})) },
          schema: {
            definitionsApi: {
              getAll: vi.fn(async () => ({ results: [{ typeId: 1, label: 'Primary' }] })),
            },
          },
        },
      },
    },
    apiRequest: vi.fn(async () => ({
      json: async () => ({ id: 'mock-id', name: 'Mock', state: 'DRAFT', createdAt: new Date().toISOString(), statistics: {} }),
    })),
    oauth: {
      tokensApi: {
        create: vi.fn(async () => ({ accessToken: 'mock-token', refreshToken: 'mock-refresh', expiresIn: 1800 })),
      },
    },
  } as any;
}

// ─── Mock Skill Context ─────────────────────────────────────────────────────

export function createMockContext(overrides?: Partial<SkillContext>): SkillContext {
  return {
    hubspotClient: createMockHubSpotClient(),
    auditLogger: createMockAuditLogger() as any,
    user: 'test-user',
    rateLimiter: new PQueue({ concurrency: 10 }),
    ...overrides,
  };
}
