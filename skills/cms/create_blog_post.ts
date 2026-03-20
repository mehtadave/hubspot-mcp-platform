import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  name: z.string().min(1).describe('Blog post title'),
  slug: z.string().min(1).describe('URL slug'),
  contentGroupId: z.string().describe('Blog ID (content group)'),
  postBody: z.string().optional().describe('Post HTML body'),
  metaDescription: z.string().optional(),
  authorName: z.string().optional(),
});
type In = z.infer<typeof Input>;
const Output = z.object({ postId: z.string(), title: z.string(), url: z.string(), status: z.string() });
type Out = z.infer<typeof Output>;

class CreateBlogPostSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_blog_post', description: 'Create a blog post in HubSpot CMS. Requires approval before publishing.',
    hub: 'cms', requiredScopes: ['content'], requiresApproval: true, destructive: false, riskLevel: 'high',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST', path: '/cms/v3/blogs/posts',
          body: { name: input.name, slug: input.slug, contentGroupId: input.contentGroupId, postBody: input.postBody, metaDescription: input.metaDescription, blogAuthor: input.authorName },
        })
      );
      const data = await (result as Response).json() as { id: string; name: string; url: string; state: string };
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_blog_post', target: `post:${data.id}`, input: { name: input.name }, result: 'success' });
      return this.success({ postId: data.id, title: data.name, url: data.url || `/${input.slug}`, status: data.state }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new CreateBlogPostSkill();
