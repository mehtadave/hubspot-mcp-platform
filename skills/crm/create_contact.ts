import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';
import { portalUrl, PropertiesSchema } from '../skill-types.js';

const Input = z.object({
  email: z.string().email().describe('Contact email address (required, unique identifier)'),
  firstName: z.string().min(1).max(256).optional().describe('Contact first name'),
  lastName: z.string().min(1).max(256).optional().describe('Contact last name'),
  phone: z.string().max(20).optional().describe('Phone number'),
  company: z.string().max(256).optional().describe('Company name'),
  properties: PropertiesSchema,
});
type In = z.infer<typeof Input>;

const Output = z.object({
  contactId: z.string(),
  email: z.string(),
  createdAt: z.string(),
  portalUrl: z.string(),
});
type Out = z.infer<typeof Output>;

class CreateContactSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_contact',
    description: 'Create a new contact in HubSpot CRM. Validates email uniqueness and property names against live schema.',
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
      // Validate custom properties
      if (input.properties) {
        reqs++;
        const v = await validator.validateProperties('contacts', input.properties, ctx.hubspotClient);
        if (!v.valid) return this.fail('INVALID_PROPERTIES', v.errors.join('; '), false, start, reqs);
      }

      // Check duplicate
      reqs++;
      const search = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.contacts.searchApi.doSearch({
          filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: input.email }] }],
          properties: ['email'], limit: 1, after: '0', sorts: [],
        })
      );
      if (search.total > 0) {
        return this.fail('CONTACT_EXISTS', `Contact with email ${input.email} already exists (ID: ${search.results[0].id}).`, false, start, reqs);
      }

      // Create
      const properties: Record<string, string> = {
        email: input.email,
        ...(input.firstName && { firstname: input.firstName }),
        ...(input.lastName && { lastname: input.lastName }),
        ...(input.phone && { phone: input.phone }),
        ...(input.company && { company: input.company }),
        ...input.properties,
      };

      reqs++;
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.contacts.basicApi.create({ properties, associations: [] })
      );

      await ctx.auditLogger.log({ user: ctx.user, action: 'create_contact', target: `contact:${result.id}`, input: { email: input.email }, result: 'success' });

      return this.success({ contactId: result.id, email: input.email, createdAt: result.createdAt.toISOString(), portalUrl: portalUrl('contact', result.id) }, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_contact', target: 'contact:new', input: { email: input.email }, result: 'error', error: msg });
      return this.fail(msg.includes('429') ? 'RATE_LIMITED' : 'HUBSPOT_API_ERROR', msg, msg.includes('429'), start, reqs);
    }
  }
}

export default new CreateContactSkill();
