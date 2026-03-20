import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  query: z.string().min(1).describe('Search query for knowledge base articles'),
  limit: z.number().int().min(1).max(50).default(10),
});
type In = z.infer<typeof Input>;
const Output = z.object({ total: z.number(), articles: z.array(z.object({ id: z.string(), title: z.string(), url: z.string().optional() })) });
type Out = z.infer<typeof Output>;

class SearchKnowledgeBaseSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'search_knowledge_base', description: 'Search HubSpot knowledge base articles by keyword.',
    hub: 'service', requiredScopes: ['content'], requiresApproval: false, destructive: false, riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'GET',
          path: `/cms/v3/blogs/posts?name__icontains=${encodeURIComponent(input.query)}&limit=${input.limit}&content_group_id=knowledge-base`,
        })
      );
      const data = await (result as Response).json() as { total: number; results: Array<{ id: string; name: string; url: string }> };
      return this.success({
        total: data.total || 0,
        articles: (data.results || []).map((a) => ({ id: a.id, title: a.name, url: a.url })),
      }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new SearchKnowledgeBaseSkill();
