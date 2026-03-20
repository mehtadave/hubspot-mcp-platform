import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  name: z.string().min(1).describe('Internal page name'),
  slug: z.string().min(1).describe('URL slug (e.g., "about-us")'),
  templatePath: z.string().optional().describe('HubSpot template path'),
  htmlContent: z.string().optional().describe('Page HTML body content'),
  metaTitle: z.string().optional().describe('SEO title'),
  metaDescription: z.string().optional().describe('SEO meta description'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ pageId: z.string(), name: z.string(), url: z.string(), status: z.string() });
type Out = z.infer<typeof Output>;

class CreatePageSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_page', description: 'Create a new website page in HubSpot CMS. Requires approval before publishing.',
    hub: 'cms', requiredScopes: ['content'], requiresApproval: true, destructive: false, riskLevel: 'high',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST', path: '/cms/v3/pages/site-pages',
          body: {
            name: input.name, slug: input.slug,
            templatePath: input.templatePath,
            htmlTitle: input.metaTitle || input.name,
            metaDescription: input.metaDescription,
            layoutSections: input.htmlContent ? { main: { rows: [{ columns: [{ html: input.htmlContent }] }] } } : undefined,
          },
        })
      );
      const data = await (result as Response).json() as { id: string; name: string; url: string; state: string };
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_page', target: `page:${data.id}`, input: { name: input.name, slug: input.slug }, result: 'success' });
      return this.success({ pageId: data.id, name: data.name, url: data.url || `/${input.slug}`, status: data.state }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new CreatePageSkill();
