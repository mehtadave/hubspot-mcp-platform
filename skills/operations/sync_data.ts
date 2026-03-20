import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  objectType: z.enum(['contacts', 'companies', 'deals', 'tickets']).describe('Object type to sync'),
  records: z.array(z.object({
    idProperty: z.string().describe('Property name used as unique ID (e.g., "email")'),
    idValue: z.string().describe('Value of the ID property'),
    properties: z.record(z.string(), z.string()).describe('Properties to upsert'),
  })).min(1).max(100).describe('Records to upsert (max 100 per batch)'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ created: z.number(), updated: z.number(), errors: z.number(), details: z.array(z.string()) });
type Out = z.infer<typeof Output>;

class SyncDataSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'sync_data', description: 'Batch upsert records into HubSpot CRM using the imports/batch API. Creates or updates based on a unique ID property.',
    hub: 'operations', requiredScopes: ['crm.objects.contacts.write', 'crm.objects.companies.write'], requiresApproval: false, destructive: false, riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let created = 0, updated = 0, errors = 0;
    const details: string[] = [];

    for (const record of input.records) {
      try {
        // Search for existing record
        const search = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.contacts.searchApi.doSearch({
            filterGroups: [{ filters: [{ propertyName: record.idProperty, operator: 'EQ', value: record.idValue }] }],
            properties: [record.idProperty], limit: 1, after: '0', sorts: [],
          })
        );

        if (search.total > 0) {
          await ctx.rateLimiter.add(() =>
            (ctx.hubspotClient.crm as any)[input.objectType].basicApi.update(search.results[0].id, { properties: record.properties })
          );
          updated++;
        } else {
          await ctx.rateLimiter.add(() =>
            (ctx.hubspotClient.crm as any)[input.objectType].basicApi.create({ properties: { [record.idProperty]: record.idValue, ...record.properties }, associations: [] })
          );
          created++;
        }
      } catch (error) {
        errors++;
        details.push(`${record.idValue}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    await ctx.auditLogger.log({ user: ctx.user, action: 'sync_data', target: `batch:${input.objectType}`, input: { count: input.records.length }, result: errors === 0 ? 'success' : 'partial' });
    return this.success({ created, updated, errors, details }, start, input.records.length * 2);
  }
}
export default new SyncDataSkill();
