import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { portalUrl } from '../skill-types.js';

const Input = z.object({
  ticketId: z.string().describe('HubSpot ticket ID'),
  properties: z.record(z.string(), z.string()).min(1).describe('Properties to update'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ ticketId: z.string(), updatedAt: z.string(), portalUrl: z.string() });
type Out = z.infer<typeof Output>;

class UpdateTicketSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'update_ticket', description: 'Update an existing ticket in HubSpot Service Hub.',
    hub: 'service', requiredScopes: ['tickets'], requiresApproval: false, destructive: false, riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.tickets.basicApi.update(input.ticketId, { properties: input.properties })
      );
      await ctx.auditLogger.log({ user: ctx.user, action: 'update_ticket', target: `ticket:${input.ticketId}`, input: { properties: Object.keys(input.properties) }, result: 'success' });
      return this.success({ ticketId: result.id, updatedAt: result.updatedAt.toISOString(), portalUrl: portalUrl('ticket', result.id) }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new UpdateTicketSkill();
