import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { portalUrl, PropertiesSchema } from '../skill-types.js';

const Input = z.object({
  subject: z.string().min(1).describe('Ticket subject'),
  description: z.string().optional().describe('Ticket description'),
  pipeline: z.string().optional().describe('Pipeline ID'),
  stage: z.string().optional().describe('Stage ID'),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
  properties: PropertiesSchema,
});
type In = z.infer<typeof Input>;
const Output = z.object({ ticketId: z.string(), subject: z.string(), createdAt: z.string(), portalUrl: z.string() });
type Out = z.infer<typeof Output>;

class CreateTicketSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_ticket', description: 'Create a support ticket in HubSpot Service Hub.',
    hub: 'service', requiredScopes: ['tickets'], requiresApproval: false, destructive: false, riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const properties: Record<string, string> = {
        subject: input.subject,
        ...(input.description && { content: input.description }),
        ...(input.pipeline && { hs_pipeline: input.pipeline }),
        ...(input.stage && { hs_pipeline_stage: input.stage }),
        ...(input.priority && { hs_ticket_priority: input.priority }),
        ...input.properties,
      };
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.tickets.basicApi.create({ properties, associations: [] })
      );
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_ticket', target: `ticket:${result.id}`, input: { subject: input.subject }, result: 'success' });
      return this.success({ ticketId: result.id, subject: input.subject, createdAt: result.createdAt.toISOString(), portalUrl: portalUrl('ticket', result.id) }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new CreateTicketSkill();
