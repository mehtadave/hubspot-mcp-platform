import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';
import { portalUrl } from '../skill-types.js';

const Input = z.object({
  contactId: z.string().describe('HubSpot contact ID to update'),
  properties: z.record(z.string(), z.string()).min(1).describe('Properties to update as key-value pairs'),
});
type In = z.infer<typeof Input>;

const Output = z.object({
  contactId: z.string(),
  updatedAt: z.string(),
  portalUrl: z.string(),
});
type Out = z.infer<typeof Output>;

class UpdateContactSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'update_contact',
    description: 'Update properties on an existing HubSpot contact. Validates property names against live schema before writing.',
    hub: 'crm',
    requiredScopes: ['crm.objects.contacts.write'],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let reqs = 0;

    try {
      reqs++;
      const v = await validator.validateProperties('contacts', input.properties, ctx.hubspotClient);
      if (!v.valid) return this.fail('INVALID_PROPERTIES', v.errors.join('; '), false, start, reqs);

      reqs++;
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.contacts.basicApi.update(input.contactId, { properties: input.properties })
      );

      await ctx.auditLogger.log({ user: ctx.user, action: 'update_contact', target: `contact:${input.contactId}`, input: { properties: Object.keys(input.properties) }, result: 'success' });

      return this.success({ contactId: result.id, updatedAt: result.updatedAt.toISOString(), portalUrl: portalUrl('contact', result.id) }, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, reqs);
    }
  }
}

export default new UpdateContactSkill();
