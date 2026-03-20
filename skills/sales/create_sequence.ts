import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const StepSchema = z.object({
  type: z.enum(['email', 'task']).describe('Step type'),
  subject: z.string().optional().describe('Email subject or task title'),
  body: z.string().optional().describe('Email body or task description'),
  delayDays: z.number().int().min(0).default(0).describe('Days to wait before this step'),
});

const Input = z.object({
  name: z.string().min(1).describe('Sequence name'),
  steps: z.array(StepSchema).min(1).describe('Sequence steps'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ sequenceId: z.string(), name: z.string(), stepCount: z.number() });
type Out = z.infer<typeof Output>;

class CreateSequenceSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_sequence', description: 'Create a sales sequence with email and task steps. Requires approval.',
    hub: 'sales', requiredScopes: ['automation'], requiresApproval: true, destructive: false, riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST', path: '/automation/v3/sequences',
          body: { name: input.name, steps: input.steps.map((s, i) => ({ ...s, order: i })) },
        })
      );
      const data = await (result as Response).json() as { id: string; name: string };
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_sequence', target: `sequence:${data.id}`, input: { name: input.name }, result: 'success' });
      return this.success({ sequenceId: data.id, name: data.name, stepCount: input.steps.length }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new CreateSequenceSkill();
