import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  query: z.string().min(1).describe('Search query (searches across name, email, phone, company)'),
  properties: z.array(z.string()).default(['email', 'firstname', 'lastname', 'company']).describe('Properties to return'),
  limit: z.number().int().min(1).max(100).default(20),
  after: z.string().optional().describe('Pagination cursor'),
});
type In = z.infer<typeof Input>;

const Output = z.object({
  total: z.number(),
  results: z.array(z.object({ id: z.string(), properties: z.record(z.string(), z.string().nullable()) })),
  nextCursor: z.string().optional(),
});
type Out = z.infer<typeof Output>;

class SearchContactsSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'search_contacts',
    description: 'Search HubSpot contacts by query string. Returns matching contacts with requested properties.',
    hub: 'crm',
    requiredScopes: ['crm.objects.contacts.read'],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const response = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.contacts.searchApi.doSearch({
          query: input.query,
          properties: input.properties,
          limit: input.limit,
          after: input.after || '0',
          sorts: [],
          filterGroups: [],
        })
      );

      return this.success({
        total: response.total,
        results: response.results.map((r) => ({ id: r.id, properties: r.properties as Record<string, string | null> })),
        nextCursor: response.paging?.next?.after,
      }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}

export default new SearchContactsSkill();
