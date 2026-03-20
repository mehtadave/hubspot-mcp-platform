import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const FieldSchema = z.object({
  name: z.string().describe('Field property name'),
  label: z.string().describe('Field display label'),
  type: z.enum(['text', 'email', 'phone', 'number', 'textarea', 'select', 'checkbox', 'date']).default('text'),
  required: z.boolean().default(false),
});

const Input = z.object({
  name: z.string().min(1).describe('Form name'),
  fields: z.array(FieldSchema).min(1).describe('Form fields'),
  submitButtonText: z.string().default('Submit'),
  notifyEmails: z.array(z.string().email()).optional().describe('Emails to notify on submission'),
});
type In = z.infer<typeof Input>;

const Output = z.object({ formId: z.string(), name: z.string(), portalUrl: z.string() });
type Out = z.infer<typeof Output>;

class CreateFormSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_form',
    description: 'Create a new form in HubSpot Marketing Hub.',
    hub: 'marketing',
    requiredScopes: ['forms'],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/marketing/v3/forms',
          body: {
            name: input.name,
            formType: 'hubspot',
            fieldGroups: input.fields.map((f) => ({
              fields: [{ name: f.name, label: f.label, fieldType: f.type, required: f.required }],
            })),
            configuration: { submitButtonText: input.submitButtonText },
          },
        })
      );

      const data = await (result as Response).json() as { id: string; name: string };
      const portalId = process.env.HUBSPOT_PORTAL_ID || 'unknown';

      return this.success({ formId: data.id, name: data.name, portalUrl: `https://app.hubspot.com/forms/${portalId}/editor/${data.id}` }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}

export default new CreateFormSkill();
