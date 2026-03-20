import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  targetUrl: z.string().url().describe('Webhook target URL'),
  eventType: z.string().describe('HubSpot event type (e.g., "contact.creation", "deal.propertyChange")'),
  propertyName: z.string().optional().describe('Property to watch (for propertyChange events)'),
  active: z.boolean().default(true),
});
type In = z.infer<typeof Input>;
const Output = z.object({ webhookId: z.string(), targetUrl: z.string(), eventType: z.string(), active: z.boolean() });
type Out = z.infer<typeof Output>;

class CreateWebhookSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_webhook', description: 'Create a webhook subscription in HubSpot Operations Hub. Requires approval.',
    hub: 'operations', requiredScopes: ['automation'], requiresApproval: true, destructive: false, riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const appId = process.env.HUBSPOT_APP_ID;
      if (!appId) return this.fail('CONFIG_ERROR', 'HUBSPOT_APP_ID required for webhook subscriptions.', false, start, 0);

      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST', path: `/webhooks/v3/${appId}/subscriptions`,
          body: { eventType: input.eventType, propertyName: input.propertyName, active: input.active },
        })
      );
      const data = await (result as Response).json() as { id: string; eventType: string; active: boolean };
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_webhook', target: `webhook:${data.id}`, input: { eventType: input.eventType, targetUrl: input.targetUrl }, result: 'success' });
      return this.success({ webhookId: data.id, targetUrl: input.targetUrl, eventType: data.eventType, active: data.active }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new CreateWebhookSkill();
