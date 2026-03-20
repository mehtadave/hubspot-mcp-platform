import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  themeName: z.string().min(1).describe('Theme name or path in HubSpot design manager'),
  environmentId: z.string().optional().describe('Target environment ID'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ themeName: z.string(), deployed: z.boolean(), message: z.string() });
type Out = z.infer<typeof Output>;

class DeployThemeSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'deploy_theme', description: 'Deploy a theme to HubSpot CMS. Requires approval.',
    hub: 'cms', requiredScopes: ['content', 'cms.domains.read'], requiresApproval: true, destructive: false, riskLevel: 'high',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST', path: '/cms/v3/themes/deploy',
          body: { themePath: input.themeName, environmentId: input.environmentId },
        })
      );
      await ctx.auditLogger.log({ user: ctx.user, action: 'deploy_theme', target: `theme:${input.themeName}`, input: { themeName: input.themeName }, result: 'success' });
      return this.success({ themeName: input.themeName, deployed: true, message: 'Theme deployed successfully.' }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new DeployThemeSkill();
