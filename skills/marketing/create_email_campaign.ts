import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  name: z.string().min(1).describe('Campaign name'),
  subject: z.string().min(1).describe('Email subject line'),
  senderName: z.string().min(1).describe('From name'),
  senderEmail: z.string().email().describe('From email address'),
  contentHtml: z.string().optional().describe('Email HTML body'),
  listIds: z.array(z.string()).optional().describe('Contact list IDs to send to'),
});
type In = z.infer<typeof Input>;

const Output = z.object({ campaignId: z.string(), name: z.string(), status: z.string(), createdAt: z.string() });
type Out = z.infer<typeof Output>;

class CreateEmailCampaignSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_email_campaign',
    description: 'Create a marketing email campaign in HubSpot. Requires approval before sending.',
    hub: 'marketing',
    requiredScopes: ['content'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'high',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/marketing/v3/emails',
          body: {
            name: input.name,
            subject: input.subject,
            from: { name: input.senderName, email: input.senderEmail },
            content: input.contentHtml ? { html: input.contentHtml } : undefined,
          },
        })
      );

      const data = await (result as Response).json() as { id: string; name: string; state: string; createdAt: string };

      await ctx.auditLogger.log({ user: ctx.user, action: 'create_email_campaign', target: `campaign:${data.id}`, input: { name: input.name }, result: 'success' });

      return this.success({ campaignId: data.id, name: data.name, status: data.state, createdAt: data.createdAt }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}

export default new CreateEmailCampaignSkill();
