import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';
import { portalUrl, PropertiesSchema } from '../skill-types.js';

const Input = z.object({
  name: z.string().min(1).max(256).describe('Company name'),
  domain: z.string().optional().describe('Company website domain'),
  industry: z.string().optional().describe('Industry'),
  properties: PropertiesSchema,
});
type In = z.infer<typeof Input>;

const Output = z.object({ companyId: z.string(), name: z.string(), createdAt: z.string(), portalUrl: z.string() });
type Out = z.infer<typeof Output>;

class CreateCompanySkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_company',
    description: 'Create a new company in HubSpot CRM.',
    hub: 'crm',
    requiredScopes: ['crm.objects.companies.write'],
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
      if (input.properties) {
        reqs++;
        const v = await validator.validateProperties('companies', input.properties, ctx.hubspotClient);
        if (!v.valid) return this.fail('INVALID_PROPERTIES', v.errors.join('; '), false, start, reqs);
      }

      const properties: Record<string, string> = {
        name: input.name,
        ...(input.domain && { domain: input.domain }),
        ...(input.industry && { industry: input.industry }),
        ...input.properties,
      };

      reqs++;
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.companies.basicApi.create({ properties, associations: [] })
      );

      await ctx.auditLogger.log({ user: ctx.user, action: 'create_company', target: `company:${result.id}`, input: { name: input.name }, result: 'success' });

      return this.success({ companyId: result.id, name: input.name, createdAt: result.createdAt.toISOString(), portalUrl: portalUrl('company', result.id) }, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, reqs);
    }
  }
}

export default new CreateCompanySkill();
