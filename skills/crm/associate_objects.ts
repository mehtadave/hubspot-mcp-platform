import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';

const Input = z.object({
  fromObjectType: z.enum(['contacts', 'companies', 'deals', 'tickets']).describe('Source object type'),
  fromObjectId: z.string().describe('Source object ID'),
  toObjectType: z.enum(['contacts', 'companies', 'deals', 'tickets']).describe('Target object type'),
  toObjectId: z.string().describe('Target object ID'),
  associationType: z.string().optional().describe('Association type label (uses default if omitted)'),
});
type In = z.infer<typeof Input>;

const Output = z.object({ fromObjectId: z.string(), toObjectId: z.string(), associationType: z.string(), created: z.boolean() });
type Out = z.infer<typeof Output>;

class AssociateObjectsSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'associate_objects',
    description: 'Create an association between two HubSpot CRM objects (e.g., link a contact to a company or a deal to a contact).',
    hub: 'crm',
    requiredScopes: ['crm.objects.contacts.write', 'crm.objects.companies.write'],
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
      // Validate association type exists
      reqs++;
      const valid = await validator.validateAssociation(input.fromObjectType, input.toObjectType, ctx.hubspotClient);
      if (!valid) {
        return this.fail('INVALID_ASSOCIATION', `No association defined between ${input.fromObjectType} and ${input.toObjectType}.`, false, start, reqs);
      }

      // Get default association type if not specified
      let typeId: number;
      reqs++;
      const defs = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.associations.v4.schema.definitionsApi.getAll(input.fromObjectType, input.toObjectType)
      );

      if (input.associationType) {
        const match = defs.results.find((d) => d.label === input.associationType || String(d.typeId) === input.associationType);
        if (!match) return this.fail('INVALID_ASSOCIATION_TYPE', `Association type '${input.associationType}' not found.`, false, start, reqs);
        typeId = match.typeId;
      } else {
        typeId = defs.results[0]?.typeId;
        if (!typeId) return this.fail('NO_DEFAULT_ASSOCIATION', 'No association types defined.', false, start, reqs);
      }

      // Create association
      reqs++;
      await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.associations.v4.basicApi.create(
          input.fromObjectType, input.fromObjectId,
          input.toObjectType, input.toObjectId,
          [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: typeId }]
        )
      );

      await ctx.auditLogger.log({
        user: ctx.user, action: 'associate_objects',
        target: `${input.fromObjectType}:${input.fromObjectId}->${input.toObjectType}:${input.toObjectId}`,
        input: { fromObjectType: input.fromObjectType, toObjectType: input.toObjectType }, result: 'success',
      });

      return this.success({
        fromObjectId: input.fromObjectId, toObjectId: input.toObjectId,
        associationType: input.associationType || String(typeId), created: true,
      }, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, reqs);
    }
  }
}

export default new AssociateObjectsSkill();
