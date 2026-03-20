import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  pageId: z.string().describe('HubSpot page ID'),
  properties: z.record(z.string(), z.string()).min(1).describe('Page properties to update (name, slug, htmlTitle, metaDescription, etc.)'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ pageId: z.string(), updatedAt: z.string() });
type Out = z.infer<typeof Output>;

class UpdatePageSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'update_page', description: 'Update an existing page in HubSpot CMS. Requires approval.',
    hub: 'cms', requiredScopes: ['content'], requiresApproval: true, destructive: false, riskLevel: 'high',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'PATCH', path: `/cms/v3/pages/site-pages/${input.pageId}`, body: input.properties })
      );
      const data = await (result as Response).json() as { id: string; updatedAt: string };
      await ctx.auditLogger.log({ user: ctx.user, action: 'update_page', target: `page:${input.pageId}`, input: { properties: Object.keys(input.properties) }, result: 'success' });
      return this.success({ pageId: data.id, updatedAt: data.updatedAt }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new UpdatePageSkill();
