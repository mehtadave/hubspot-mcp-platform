import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  name: z.string().min(1).describe('Chatflow name'),
  type: z.enum(['live_chat', 'bot']).default('bot').describe('Chatflow type'),
  welcomeMessage: z.string().optional().describe('Initial greeting message'),
  targetPages: z.array(z.string()).optional().describe('Page URLs where chatflow appears'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ chatflowId: z.string(), name: z.string(), type: z.string() });
type Out = z.infer<typeof Output>;

class CreateChatflowSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_chatflow', description: 'Create a chatflow (live chat or bot) in HubSpot Service Hub. Requires approval.',
    hub: 'service', requiredScopes: ['automation'], requiresApproval: true, destructive: false, riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST', path: '/conversations/v3/chatflows',
          body: { name: input.name, type: input.type, welcomeMessage: input.welcomeMessage, targetPages: input.targetPages },
        })
      );
      const data = await (result as Response).json() as { id: string; name: string; type: string };
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_chatflow', target: `chatflow:${data.id}`, input: { name: input.name }, result: 'success' });
      return this.success({ chatflowId: data.id, name: data.name, type: data.type }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new CreateChatflowSkill();
