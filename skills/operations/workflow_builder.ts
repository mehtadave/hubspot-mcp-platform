import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';

// ─── Constants: HubSpot Platform Limits ─────────────────────────────────────

const LIMITS = {
  /** Maximum workflows allowed per portal (Professional/Enterprise). */
  MAX_WORKFLOWS_PER_PORTAL: 500,
  /** Maximum actions in a single workflow. */
  MAX_ACTIONS_PER_WORKFLOW: 256,
  /** Maximum branch nesting depth before HubSpot rejects the flow. */
  MAX_BRANCH_DEPTH: 10,
  /** Workflow name max length enforced by the API. */
  MAX_NAME_LENGTH: 256,
  /** Threshold: enrollment filters matching more than this % of the database trigger a warning. */
  BROAD_FILTER_THRESHOLD_PERCENT: 40,
  /** Property types that only support equality/inequality operators. */
  EQUALITY_ONLY_TYPES: new Set(['bool', 'enumeration']),
  /** Property types that support numeric comparison operators. */
  NUMERIC_COMPARABLE_TYPES: new Set(['number', 'date', 'datetime']),
} as const;

// ─── Operator Compatibility Map ─────────────────────────────────────────────

/** Maps property types to the set of operators that are valid for that type. */
const VALID_OPERATORS_BY_PROPERTY_TYPE: Record<string, Set<string>> = {
  string: new Set(['EQ', 'NEQ', 'CONTAINS', 'NOT_CONTAINS', 'IS_KNOWN', 'IS_UNKNOWN']),
  phone_number: new Set(['EQ', 'NEQ', 'CONTAINS', 'NOT_CONTAINS', 'IS_KNOWN', 'IS_UNKNOWN']),
  number: new Set(['EQ', 'NEQ', 'GT', 'LT', 'GTE', 'LTE', 'IS_KNOWN', 'IS_UNKNOWN']),
  date: new Set(['EQ', 'NEQ', 'GT', 'LT', 'GTE', 'LTE', 'IS_KNOWN', 'IS_UNKNOWN']),
  datetime: new Set(['EQ', 'NEQ', 'GT', 'LT', 'GTE', 'LTE', 'IS_KNOWN', 'IS_UNKNOWN']),
  bool: new Set(['EQ', 'NEQ', 'IS_KNOWN', 'IS_UNKNOWN']),
  enumeration: new Set(['EQ', 'NEQ', 'CONTAINS', 'NOT_CONTAINS', 'IS_KNOWN', 'IS_UNKNOWN']),
};

/** Actions that are only valid for specific object types. */
const OBJECT_SPECIFIC_ACTIONS: Record<string, Set<string>> = {
  send_email: new Set(['contacts']),
  send_internal_email: new Set(['contacts', 'companies', 'deals', 'tickets', 'custom']),
  rotate_owner: new Set(['contacts', 'companies', 'deals', 'tickets']),
};

// ─── Object Type Resolution ─────────────────────────────────────────────────

const OBJECT_TYPE_IDS: Record<string, string> = {
  contacts: '0-1',
  companies: '0-2',
  deals: '0-3',
  tickets: '0-5',
  custom: '0-0',
};

// ─── Schemas ────────────────────────────────────────────────────────────────

const EnrollmentFilterSchema = z.object({
  property: z.string().min(1).describe('HubSpot property internal name'),
  operator: z.enum([
    'EQ', 'NEQ', 'GT', 'LT', 'GTE', 'LTE',
    'CONTAINS', 'NOT_CONTAINS', 'IS_KNOWN', 'IS_UNKNOWN',
  ]).describe('Comparison operator'),
  value: z.string().optional().describe('Value to compare against (not required for IS_KNOWN / IS_UNKNOWN)'),
});
type EnrollmentFilter = z.infer<typeof EnrollmentFilterSchema>;

const WorkflowActionSchema: z.ZodType<WorkflowAction> = z.object({
  type: z.enum([
    'delay', 'branch', 'set_property', 'send_email', 'send_internal_email',
    'create_task', 'enroll_in_workflow', 'remove_from_workflow', 'webhook',
    'rotate_owner', 'copy_property', 'create_record', 'send_slack_notification',
  ]).describe('Action type'),
  config: z.record(z.string(), z.unknown()).describe('Action-specific configuration'),
  childActions: z.array(z.lazy(() => WorkflowActionSchema)).optional().describe('Nested actions (for branches)'),
});

interface WorkflowAction {
  type: string;
  config: Record<string, unknown>;
  childActions?: WorkflowAction[];
}

const GoalCriteriaSchema = z.object({
  property: z.string().min(1),
  operator: z.string().min(1),
  value: z.string(),
}).describe('Goal criteria that un-enrolls records when met');

const ScheduleSchema = z.object({
  days: z.array(z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'])).min(1),
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(0).max(23),
  timezone: z.string().default('America/New_York'),
}).describe('Execution window — only run actions during these times');

const Input = z.object({
  name: z.string().min(1).max(LIMITS.MAX_NAME_LENGTH).describe('Workflow name'),
  objectType: z.enum(['contacts', 'companies', 'deals', 'tickets', 'custom']).describe('Object the workflow operates on'),
  triggerType: z.enum([
    'filter_based', 'form_submission', 'page_view', 'property_change',
    'deal_stage_change', 'ticket_status_change', 'date_based', 'event_based', 'manual',
  ]).describe('What triggers enrollment'),
  enrollmentFilters: z.array(EnrollmentFilterSchema).optional().describe('Filter criteria for enrollment'),
  reEnrollment: z.boolean().default(false).describe('Allow re-enrollment'),
  reEnrollmentTriggerProperties: z.array(z.string()).optional().describe(
    'When re-enrollment is enabled, limit re-enrollment to changes on these properties only'
  ),
  suppressionListIds: z.array(z.string()).optional().describe('Contact list IDs to exclude from enrollment'),
  actions: z.array(WorkflowActionSchema).min(1).describe('Ordered list of workflow actions'),
  goalCriteria: GoalCriteriaSchema.optional(),
  schedule: ScheduleSchema.optional(),
  dryRun: z.boolean().default(false).describe(
    'If true, runs all validations and pre-flight checks but does NOT create the workflow. Returns what WOULD happen.'
  ),
});
type In = z.infer<typeof Input>;

const WarningSchema = z.object({
  code: z.string(),
  message: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
});
type Warning = z.infer<typeof WarningSchema>;

const RollbackInfoSchema = z.object({
  workflowId: z.string(),
  deleteEndpoint: z.string(),
  createdAt: z.string(),
});

const Output = z.object({
  workflowId: z.string().describe('Created workflow ID, or "DRY_RUN" if dryRun was true'),
  name: z.string(),
  status: z.string(),
  actionCount: z.number(),
  portalUrl: z.string(),
  dryRun: z.boolean(),
  warnings: z.array(WarningSchema).describe('Best-practice warnings — workflow was created but review these'),
  impactEstimate: z.object({
    estimatedEnrollmentCount: z.number().describe('Approximate number of records matching enrollment filters'),
    totalRecordsInObject: z.number().describe('Total records in the object type'),
    enrollmentPercentage: z.number().describe('Estimated % of database that would be enrolled'),
  }).optional().describe('Enrollment impact estimate (when filters are provided)'),
  rollback: RollbackInfoSchema.optional().describe('Information needed to undo this action'),
});
type Out = z.infer<typeof Output>;

// ─── Preflight Check Result ─────────────────────────────────────────────────

interface PreflightResult {
  errors: Array<{ code: string; message: string; fix: string }>;
  warnings: Warning[];
  impactEstimate?: {
    estimatedEnrollmentCount: number;
    totalRecordsInObject: number;
    enrollmentPercentage: number;
  };
  requestCount: number;
}

// ─── Skill Implementation ───────────────────────────────────────────────────

class WorkflowBuilderSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'workflow_builder',
    description:
      'Build a complete HubSpot automation workflow with triggers, enrollment filters, branching logic, ' +
      'multi-step actions, goal criteria, and execution schedules. Supports contacts, companies, deals, ' +
      'and tickets. Includes dry-run mode, pre-flight validation, best-practice enforcement, and impact estimation.',
    hub: 'operations',
    requiredScopes: ['automation'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'high',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  // ─── Main Execution ─────────────────────────────────────────────────────

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let totalRequests = 0;

    try {
      // ── Step 1: Run all pre-flight checks ───────────────────────────
      const preflight = await this.runPreflightChecks(input, ctx);
      totalRequests += preflight.requestCount;

      // If pre-flight found hard errors, stop immediately with rich context
      if (preflight.errors.length > 0) {
        const errorSummary = preflight.errors
          .map((e) => `[${e.code}] ${e.message}\n  Fix: ${e.fix}`)
          .join('\n\n');
        return this.fail(
          'PREFLIGHT_VALIDATION_FAILED',
          `Workflow cannot be created — ${preflight.errors.length} issue(s) found:\n\n${errorSummary}`,
          false,
          start,
          totalRequests,
        );
      }

      // ── Step 2: Dry-run mode — return what WOULD happen ─────────────
      if (input.dryRun) {
        const portalId = process.env.HUBSPOT_PORTAL_ID || 'unknown';
        return this.success(
          {
            workflowId: 'DRY_RUN',
            name: input.name,
            status: 'not_created',
            actionCount: this.countAllActions(input.actions),
            portalUrl: `https://app.hubspot.com/workflows/${portalId}`,
            dryRun: true,
            warnings: preflight.warnings,
            impactEstimate: preflight.impactEstimate,
          },
          start,
          totalRequests,
        );
      }

      // ── Step 3: Build and create the workflow ───────────────────────
      const workflowDef = this.buildWorkflowDefinition(input);

      totalRequests++;
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/automation/v4/flows',
          body: workflowDef,
        }),
      );

      const data = await (result as Response).json() as {
        id: string;
        name: string;
        status: string;
      };
      const portalId = process.env.HUBSPOT_PORTAL_ID || 'unknown';
      const workflowId = data.id;

      // ── Step 4: Audit log ───────────────────────────────────────────
      await ctx.auditLogger.log({
        user: ctx.user,
        action: 'workflow_builder',
        target: `workflow:${workflowId}`,
        input: {
          name: input.name,
          objectType: input.objectType,
          triggerType: input.triggerType,
          actionCount: this.countAllActions(input.actions),
          dryRun: false,
          warningCount: preflight.warnings.length,
        },
        result: 'success',
      });

      // ── Step 5: Return result with warnings and rollback context ────
      return this.success(
        {
          workflowId,
          name: data.name || input.name,
          status: data.status || 'draft',
          actionCount: this.countAllActions(input.actions),
          portalUrl: `https://app.hubspot.com/workflows/${portalId}/flow/${workflowId}`,
          dryRun: false,
          warnings: preflight.warnings,
          impactEstimate: preflight.impactEstimate,
          rollback: {
            workflowId,
            deleteEndpoint: `/automation/v4/flows/${workflowId}`,
            createdAt: new Date().toISOString(),
          },
        },
        start,
        totalRequests,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);

      // Provide richer error context for common HubSpot API errors
      const enriched = this.enrichApiError(msg, input);
      return this.fail(enriched.code, enriched.message, enriched.retryable, start, totalRequests);
    }
  }

  // ─── Pre-flight Checks ──────────────────────────────────────────────────

  private async runPreflightChecks(input: In, ctx: SkillContext): Promise<PreflightResult> {
    const errors: PreflightResult['errors'] = [];
    const warnings: Warning[] = [];
    let requestCount = 0;
    let impactEstimate: PreflightResult['impactEstimate'] | undefined;

    // ── Check 1: Portal workflow limit ────────────────────────────────
    try {
      requestCount++;
      const existingFlows = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'GET',
          path: '/automation/v4/flows',
        }),
      );
      const flowsData = await (existingFlows as Response).json() as { results?: unknown[] };
      const currentCount = flowsData.results?.length ?? 0;

      if (currentCount >= LIMITS.MAX_WORKFLOWS_PER_PORTAL) {
        errors.push({
          code: 'PORTAL_WORKFLOW_LIMIT',
          message: `Portal already has ${currentCount} workflows, which meets or exceeds the ${LIMITS.MAX_WORKFLOWS_PER_PORTAL} workflow limit.`,
          fix: 'Archive unused workflows at https://app.hubspot.com/workflows/ before creating new ones, or upgrade your HubSpot tier.',
        });
      } else if (currentCount >= LIMITS.MAX_WORKFLOWS_PER_PORTAL * 0.9) {
        warnings.push({
          code: 'APPROACHING_WORKFLOW_LIMIT',
          message: `Portal has ${currentCount}/${LIMITS.MAX_WORKFLOWS_PER_PORTAL} workflows. You are approaching the portal limit.`,
          severity: 'warning',
        });
      }

      // ── Check 1b: Duplicate name detection ──────────────────────────
      if (flowsData.results && Array.isArray(flowsData.results)) {
        const duplicate = flowsData.results.find(
          (wf: any) => typeof wf.name === 'string' && wf.name.toLowerCase() === input.name.toLowerCase(),
        );
        if (duplicate) {
          warnings.push({
            code: 'DUPLICATE_WORKFLOW_NAME',
            message: `A workflow named "${input.name}" already exists (ID: ${(duplicate as any).id}). Creating another with the same name may cause confusion.`,
            severity: 'warning',
          });
        }
      }
    } catch {
      // Non-fatal: if we can't read existing workflows, log a warning and proceed
      warnings.push({
        code: 'LIMIT_CHECK_SKIPPED',
        message: 'Could not verify portal workflow count — the portal limit check was skipped. Ensure you have not exceeded 500 workflows.',
        severity: 'info',
      });
    }

    // ── Check 2: Action count limit ───────────────────────────────────
    const totalActions = this.countAllActions(input.actions);
    if (totalActions > LIMITS.MAX_ACTIONS_PER_WORKFLOW) {
      errors.push({
        code: 'ACTION_LIMIT_EXCEEDED',
        message: `Workflow has ${totalActions} actions, exceeding the HubSpot maximum of ${LIMITS.MAX_ACTIONS_PER_WORKFLOW}.`,
        fix: 'Split complex logic into multiple workflows connected via "enroll_in_workflow" actions, or simplify your branching.',
      });
    }

    // ── Check 3: Branch depth limit ───────────────────────────────────
    const maxDepth = this.measureBranchDepth(input.actions);
    if (maxDepth > LIMITS.MAX_BRANCH_DEPTH) {
      errors.push({
        code: 'BRANCH_DEPTH_EXCEEDED',
        message: `Workflow branches are nested ${maxDepth} levels deep, exceeding the HubSpot maximum of ${LIMITS.MAX_BRANCH_DEPTH}.`,
        fix: 'Flatten nested branches by splitting into separate workflows, or use "enroll_in_workflow" to chain them together.',
      });
    }

    // ── Check 4: Validate referenced properties exist on the object ──
    if (input.enrollmentFilters && input.enrollmentFilters.length > 0) {
      try {
        const propertyNames = input.enrollmentFilters.map((f) => f.property);
        const propsMap: Record<string, string> = {};
        for (const name of propertyNames) {
          propsMap[name] = ''; // validator only needs keys
        }
        requestCount++;
        const propValidation = await validator.validateProperties(input.objectType, propsMap, ctx.hubspotClient);
        if (!propValidation.valid) {
          for (const err of propValidation.errors) {
            errors.push({
              code: 'INVALID_ENROLLMENT_PROPERTY',
              message: err,
              fix: `Use the list_properties skill to find valid properties for ${input.objectType}, or create the missing property first.`,
            });
          }
        }
      } catch {
        warnings.push({
          code: 'PROPERTY_VALIDATION_SKIPPED',
          message: 'Could not validate enrollment filter properties against the object schema. Verify property names are correct.',
          severity: 'warning',
        });
      }
    }

    // ── Check 5: Validate filter operators match property types ───────
    if (input.enrollmentFilters && input.enrollmentFilters.length > 0) {
      try {
        // Fetch property definitions so we can check operator compatibility
        requestCount++;
        const propsResponse = await ctx.hubspotClient.crm.properties.coreApi.getAll(input.objectType);
        const propsByName = new Map(propsResponse.results.map((p) => [p.name, p]));

        for (const filter of input.enrollmentFilters) {
          const propDef = propsByName.get(filter.property);
          if (!propDef) continue; // Already caught by Check 4

          const allowedOps = VALID_OPERATORS_BY_PROPERTY_TYPE[propDef.type];
          if (allowedOps && !allowedOps.has(filter.operator)) {
            errors.push({
              code: 'INVALID_OPERATOR_FOR_TYPE',
              message: `Operator "${filter.operator}" is not valid for property "${filter.property}" (type: ${propDef.type}). Allowed operators: ${[...allowedOps].join(', ')}.`,
              fix: `Change the operator to one of: ${[...allowedOps].join(', ')}.`,
            });
          }

          // Warn if operator requires a value but none was provided
          if (!['IS_KNOWN', 'IS_UNKNOWN'].includes(filter.operator) && !filter.value) {
            errors.push({
              code: 'MISSING_FILTER_VALUE',
              message: `Filter on "${filter.property}" uses operator "${filter.operator}" which requires a value, but no value was provided.`,
              fix: `Add a "value" to the enrollment filter for "${filter.property}", or switch to IS_KNOWN / IS_UNKNOWN.`,
            });
          }
        }
      } catch {
        // Non-fatal: already warned if property fetch failed
      }
    }

    // ── Check 6: Action type compatibility with object type ──────────
    for (const action of input.actions) {
      this.validateActionCompatibility(action, input.objectType, errors);
    }

    // ── Check 7: Best-practice warnings ──────────────────────────────

    // 7a: No goal criteria
    if (!input.goalCriteria) {
      warnings.push({
        code: 'NO_GOAL_CRITERIA',
        message: 'No goal criteria set. Without a goal, enrolled records stay in the workflow until all actions complete — there is no early exit for records that already converted.',
        severity: 'warning',
      });
    }

    // 7b: No suppression lists (contacts only — suppression applies to marketing workflows)
    if (input.objectType === 'contacts' && (!input.suppressionListIds || input.suppressionListIds.length === 0)) {
      warnings.push({
        code: 'NO_SUPPRESSION_LISTS',
        message: 'No suppression lists configured. Without suppression, the workflow may enroll contacts who have opted out, unsubscribed, or are marked as competitors.',
        severity: 'warning',
      });
    }

    // 7c: Delay without execution schedule
    const hasDelay = this.actionsContainType(input.actions, 'delay');
    if (hasDelay && !input.schedule) {
      warnings.push({
        code: 'DELAY_WITHOUT_SCHEDULE',
        message: 'Workflow uses delay actions but has no execution schedule. Delayed actions may fire at undesirable times (e.g., 2 AM on Sunday).',
        severity: 'warning',
      });
    }

    // 7d: Re-enrollment without clear criteria
    if (input.reEnrollment && (!input.reEnrollmentTriggerProperties || input.reEnrollmentTriggerProperties.length === 0)) {
      warnings.push({
        code: 'REENROLLMENT_WITHOUT_CRITERIA',
        message: 'Re-enrollment is enabled without specifying trigger properties. Records may re-enter the workflow on ANY property change, leading to unintended repeated automation.',
        severity: 'critical',
      });
    }

    // 7e: No enrollment filters on non-manual workflows
    if (input.triggerType !== 'manual' && (!input.enrollmentFilters || input.enrollmentFilters.length === 0)) {
      warnings.push({
        code: 'NO_ENROLLMENT_FILTERS',
        message: `Trigger type "${input.triggerType}" has no enrollment filters. Depending on configuration, this may enroll ALL ${input.objectType} records.`,
        severity: 'critical',
      });
    }

    // 7f: Send email without delay (rapid-fire emails)
    const emailActions = this.findActionsByType(input.actions, 'send_email');
    if (emailActions.length > 1) {
      const hasDelayBetween = this.hasDelayBetweenEmails(input.actions);
      if (!hasDelayBetween) {
        warnings.push({
          code: 'RAPID_FIRE_EMAILS',
          message: `Workflow contains ${emailActions.length} send_email actions without delays between them. This may result in multiple emails sent in rapid succession, which hurts deliverability and engagement.`,
          severity: 'warning',
        });
      }
    }

    // 7g: Webhook without error handling branch
    if (this.actionsContainType(input.actions, 'webhook')) {
      warnings.push({
        code: 'WEBHOOK_NO_ERROR_HANDLING',
        message: 'Workflow contains a webhook action. Consider adding a branch after the webhook to handle timeouts or HTTP error responses gracefully.',
        severity: 'info',
      });
    }

    // ── Check 8: Impact estimation ───────────────────────────────────
    if (input.enrollmentFilters && input.enrollmentFilters.length > 0) {
      try {
        requestCount++;
        impactEstimate = await this.estimateEnrollmentImpact(input, ctx);

        if (
          impactEstimate &&
          impactEstimate.enrollmentPercentage > LIMITS.BROAD_FILTER_THRESHOLD_PERCENT
        ) {
          warnings.push({
            code: 'BROAD_ENROLLMENT_FILTERS',
            message:
              `Enrollment filters would match approximately ${impactEstimate.estimatedEnrollmentCount.toLocaleString()} records ` +
              `(${impactEstimate.enrollmentPercentage.toFixed(1)}% of all ${input.objectType}). ` +
              'This is a very broad enrollment — verify this is intentional.',
            severity: 'critical',
          });
        }
      } catch {
        warnings.push({
          code: 'IMPACT_ESTIMATION_SKIPPED',
          message: 'Could not estimate enrollment impact. Verify enrollment filter breadth manually.',
          severity: 'info',
        });
      }
    }

    return { errors, warnings, impactEstimate, requestCount };
  }

  // ─── Workflow Definition Builder ────────────────────────────────────────

  private buildWorkflowDefinition(input: In): Record<string, unknown> {
    const def: Record<string, unknown> = {
      name: input.name,
      type: input.objectType === 'contacts' ? 'CONTACT_BASED' : 'OBJECT_BASED',
      objectTypeId: OBJECT_TYPE_IDS[input.objectType] || '0-1',
      enrollmentTrigger: {
        type: input.triggerType,
        filters: input.enrollmentFilters || [],
      },
      reEnrollment: input.reEnrollment,
      suppressionListIds: input.suppressionListIds || [],
      actions: this.flattenActions(input.actions),
    };

    if (input.reEnrollment && input.reEnrollmentTriggerProperties?.length) {
      (def.enrollmentTrigger as Record<string, unknown>).reEnrollmentTriggerProperties =
        input.reEnrollmentTriggerProperties;
    }

    if (input.goalCriteria) {
      def.goalCriteria = input.goalCriteria;
    }

    if (input.schedule) {
      def.executionSchedule = input.schedule;
    }

    return def;
  }

  // ─── Action Helpers ─────────────────────────────────────────────────────

  /**
   * Recursively flattens the nested action tree into the shape the HubSpot
   * Automation v4 API expects.
   */
  private flattenActions(actions: WorkflowAction[]): unknown[] {
    return actions.map((a) => ({
      actionType: a.type,
      ...a.config,
      ...(a.childActions && a.childActions.length > 0
        ? { children: this.flattenActions(a.childActions) }
        : {}),
    }));
  }

  /**
   * Recursively counts every action in the tree, including children of branches.
   */
  private countAllActions(actions: WorkflowAction[]): number {
    let count = 0;
    for (const action of actions) {
      count++;
      if (action.childActions) {
        count += this.countAllActions(action.childActions);
      }
    }
    return count;
  }

  /**
   * Measures the maximum nesting depth of branch actions.
   */
  private measureBranchDepth(actions: WorkflowAction[], currentDepth = 0): number {
    let maxDepth = currentDepth;
    for (const action of actions) {
      if (action.type === 'branch' && action.childActions) {
        const childDepth = this.measureBranchDepth(action.childActions, currentDepth + 1);
        maxDepth = Math.max(maxDepth, childDepth);
      } else if (action.childActions) {
        const childDepth = this.measureBranchDepth(action.childActions, currentDepth);
        maxDepth = Math.max(maxDepth, childDepth);
      }
    }
    return maxDepth;
  }

  /**
   * Checks whether any action (at any depth) matches the given type.
   */
  private actionsContainType(actions: WorkflowAction[], type: string): boolean {
    for (const action of actions) {
      if (action.type === type) return true;
      if (action.childActions && this.actionsContainType(action.childActions, type)) return true;
    }
    return false;
  }

  /**
   * Returns all actions matching a type, recursively.
   */
  private findActionsByType(actions: WorkflowAction[], type: string): WorkflowAction[] {
    const matches: WorkflowAction[] = [];
    for (const action of actions) {
      if (action.type === type) matches.push(action);
      if (action.childActions) {
        matches.push(...this.findActionsByType(action.childActions, type));
      }
    }
    return matches;
  }

  /**
   * Checks whether there is at least one delay action between consecutive
   * send_email actions at the top level.
   */
  private hasDelayBetweenEmails(actions: WorkflowAction[]): boolean {
    let lastEmailIndex = -1;
    for (let i = 0; i < actions.length; i++) {
      if (actions[i].type === 'send_email') {
        if (lastEmailIndex >= 0) {
          // Check if there's a delay between lastEmailIndex and i
          const between = actions.slice(lastEmailIndex + 1, i);
          if (!between.some((a) => a.type === 'delay')) {
            return false;
          }
        }
        lastEmailIndex = i;
      }
    }
    return true;
  }

  /**
   * Validates that a specific action type is compatible with the target
   * object type, and recurses into child actions.
   */
  private validateActionCompatibility(
    action: WorkflowAction,
    objectType: string,
    errors: PreflightResult['errors'],
  ): void {
    const allowedObjects = OBJECT_SPECIFIC_ACTIONS[action.type];
    if (allowedObjects && !allowedObjects.has(objectType)) {
      errors.push({
        code: 'INCOMPATIBLE_ACTION',
        message: `Action "${action.type}" is not supported for object type "${objectType}". It is only available for: ${[...allowedObjects].join(', ')}.`,
        fix: `Remove the "${action.type}" action, or change the workflow object type to one of: ${[...allowedObjects].join(', ')}.`,
      });
    }
    if (action.childActions) {
      for (const child of action.childActions) {
        this.validateActionCompatibility(child, objectType, errors);
      }
    }
  }

  // ─── Impact Estimation ──────────────────────────────────────────────────

  /**
   * Estimates how many records would match the enrollment filters by running
   * a CRM search with the same filter criteria. Returns approximate counts.
   */
  private async estimateEnrollmentImpact(
    input: In,
    ctx: SkillContext,
  ): Promise<{ estimatedEnrollmentCount: number; totalRecordsInObject: number; enrollmentPercentage: number }> {
    // Build a CRM search filter group from enrollment filters
    const filterGroup = {
      filters: (input.enrollmentFilters || []).map((f) => ({
        propertyName: f.property,
        operator: f.operator,
        value: f.value || '',
      })),
    };

    // Run a search to estimate matching records (limit 0 — we only need the total)
    const searchResult = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.apiRequest({
        method: 'POST',
        path: `/crm/v3/objects/${input.objectType}/search`,
        body: {
          filterGroups: [filterGroup],
          limit: 1,
          properties: [],
        },
      }),
    );
    const searchData = await (searchResult as Response).json() as { total: number };
    const estimatedCount = searchData.total ?? 0;

    // Get total count for the object type
    const totalResult = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.apiRequest({
        method: 'POST',
        path: `/crm/v3/objects/${input.objectType}/search`,
        body: {
          filterGroups: [],
          limit: 1,
          properties: [],
        },
      }),
    );
    const totalData = await (totalResult as Response).json() as { total: number };
    const totalCount = totalData.total ?? 1; // Avoid division by zero

    return {
      estimatedEnrollmentCount: estimatedCount,
      totalRecordsInObject: totalCount,
      enrollmentPercentage: totalCount > 0 ? (estimatedCount / totalCount) * 100 : 0,
    };
  }

  // ─── Rich Error Context ─────────────────────────────────────────────────

  /**
   * Enriches raw HubSpot API error messages with human-readable context,
   * the likely cause, and a suggested fix.
   */
  private enrichApiError(
    rawMessage: string,
    input: In,
  ): { code: string; message: string; retryable: boolean } {
    const lower = rawMessage.toLowerCase();

    if (lower.includes('429') || lower.includes('rate limit')) {
      return {
        code: 'RATE_LIMIT_EXCEEDED',
        message:
          `HubSpot API rate limit exceeded while creating workflow "${input.name}". ` +
          'The request was throttled. This is usually transient.\n\n' +
          'Fix: Retry in 10-15 seconds. If this persists, reduce concurrent API calls or contact HubSpot support about your rate limit tier.',
        retryable: true,
      };
    }

    if (lower.includes('401') || lower.includes('unauthorized')) {
      return {
        code: 'AUTHENTICATION_FAILED',
        message:
          'HubSpot API returned 401 Unauthorized. The access token may be expired or missing the "automation" scope.\n\n' +
          'Fix: Regenerate your HubSpot private app token and ensure it includes the "automation" scope under "Standard" permissions.',
        retryable: false,
      };
    }

    if (lower.includes('403') || lower.includes('forbidden')) {
      return {
        code: 'INSUFFICIENT_PERMISSIONS',
        message:
          'HubSpot API returned 403 Forbidden. Your portal may not have access to the Workflows API (requires Professional or Enterprise tier), ' +
          'or the private app token lacks the required scope.\n\n' +
          'Fix: Verify your HubSpot subscription includes Workflows, and that your private app has the "automation" scope.',
        retryable: false,
      };
    }

    if (lower.includes('409') || lower.includes('conflict')) {
      return {
        code: 'WORKFLOW_CONFLICT',
        message:
          `A conflict occurred while creating workflow "${input.name}". This may indicate a duplicate workflow or a concurrent modification.\n\n` +
          'Fix: Check if a workflow with this name already exists, or retry the request.',
        retryable: true,
      };
    }

    if (lower.includes('422') || lower.includes('validation')) {
      return {
        code: 'HUBSPOT_VALIDATION_ERROR',
        message:
          `HubSpot rejected the workflow definition for "${input.name}". The API returned a validation error: ${rawMessage}\n\n` +
          'Fix: Review the action configurations and enrollment filters. Use dryRun mode to validate before creating.',
        retryable: false,
      };
    }

    if (lower.includes('500') || lower.includes('internal server')) {
      return {
        code: 'HUBSPOT_INTERNAL_ERROR',
        message:
          'HubSpot API returned a 500 Internal Server Error. This is a server-side issue at HubSpot.\n\n' +
          'Fix: Retry in a few minutes. If the issue persists, check https://status.hubspot.com for outages.',
        retryable: true,
      };
    }

    // Generic fallback
    return {
      code: 'HUBSPOT_API_ERROR',
      message:
        `HubSpot API error while creating workflow "${input.name}": ${rawMessage}\n\n` +
        'Fix: Review the full error message above. Use dryRun mode to validate the workflow definition before creating.',
      retryable: false,
    };
  }
}

export default new WorkflowBuilderSkill();
