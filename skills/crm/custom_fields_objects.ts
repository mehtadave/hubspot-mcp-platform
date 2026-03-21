import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';

// ─── Constants ──────────────────────────────────────────────────────────────

/** HubSpot enforces a maximum of 1000 custom properties per object type. */
const HUBSPOT_CUSTOM_PROPERTY_LIMIT = 1000;

/** Standard object types that always exist in every HubSpot portal. */
const STANDARD_OBJECT_TYPES = new Set([
  'contacts', 'companies', 'deals', 'tickets',
  'line_items', 'products', 'quotes', 'feedback_submissions',
]);

/** Prefixes reserved by HubSpot for internal/system properties. */
const RESERVED_PREFIXES = ['hs_', 'hubspot_', 'hubspotutk', 'hs.', 'recent_', 'num_'];

/**
 * Fully-reserved property names that exist on all or most object types.
 * Not exhaustive, but covers the ones most likely to collide.
 */
const RESERVED_PROPERTY_NAMES = new Set([
  'id', 'createdate', 'lastmodifieddate', 'archived', 'hs_object_id',
  'hs_createdate', 'hs_lastmodifieddate', 'email', 'firstname', 'lastname',
  'company', 'phone', 'website', 'domain', 'name', 'dealname', 'amount',
  'dealstage', 'pipeline', 'closedate', 'subject', 'content', 'status',
  'hs_pipeline', 'hs_pipeline_stage', 'hs_ticket_priority',
]);

/**
 * Valid type → fieldType combinations as defined by HubSpot's property API.
 * Key = property `type`, Value = set of allowed `fieldType` values.
 */
const TYPE_FIELDTYPE_MATRIX: Record<string, Set<string>> = {
  string:       new Set(['text', 'textarea', 'phonenumber', 'select', 'radio', 'checkbox']),
  number:       new Set(['number']),
  date:         new Set(['date']),
  datetime:     new Set(['date']),
  enumeration:  new Set(['select', 'radio', 'checkbox', 'booleancheckbox']),
  bool:         new Set(['booleancheckbox']),
  phone_number: new Set(['phonenumber']),
};

/** HubSpot tier-based custom object limits (approximate). */
const CUSTOM_OBJECT_TIER_LIMITS: Record<string, number> = {
  starter: 0,
  professional: 10,
  enterprise: 10,
};

const SNAKE_CASE_RE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

// ─── Pre-flight diagnostic types ────────────────────────────────────────────

interface PreflightDiagnostic {
  property: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
  suggestion?: string;
}

// ─── Zod schemas ────────────────────────────────────────────────────────────

const PropertyDefinition = z.object({
  name: z.string().min(1).max(100)
    .regex(/^[a-z][a-z0-9_]*$/, 'Must be lowercase alphanumeric with underscores, starting with a letter')
    .describe('Internal property name (e.g., "renewal_date")'),
  label: z.string().min(1).max(256).describe('Display label (e.g., "Renewal Date")'),
  type: z.enum(['string', 'number', 'date', 'datetime', 'enumeration', 'bool', 'phone_number'])
    .describe('Property data type'),
  fieldType: z.enum(['text', 'textarea', 'number', 'date', 'select', 'radio', 'checkbox', 'booleancheckbox', 'phonenumber'])
    .describe('Form field type — must be compatible with the chosen type'),
  groupName: z.string().default('contactinformation').describe('Property group (must already exist on the target object)'),
  description: z.string().optional().describe('Property description shown in HubSpot UI'),
  options: z.array(z.object({
    label: z.string().min(1),
    value: z.string().min(1),
    displayOrder: z.number().int().optional(),
  })).optional().describe('Options for enumeration/select/radio/checkbox properties'),
  hasUniqueValue: z.boolean().default(false).describe('Enforce unique values across all records'),
  hidden: z.boolean().default(false).describe('Hide from HubSpot UI forms'),
  formField: z.boolean().default(true).describe('Make available in HubSpot forms'),
});

const Input = z.object({
  action: z.enum(['create_properties', 'create_custom_object', 'create_property_group'])
    .describe('What to create'),
  objectType: z.string().default('contacts')
    .describe('Target object type (contacts, companies, deals, tickets, or a custom object API name)'),
  properties: z.array(PropertyDefinition).optional()
    .describe('Properties to create (required for create_properties)'),
  customObject: z.object({
    name: z.string().min(1).max(100).describe('Singular object name (e.g., "Project")'),
    pluralName: z.string().optional().describe('Plural name (defaults to singular + "s")'),
    primaryProperty: z.object({
      name: z.string().min(1),
      label: z.string().min(1),
      type: z.enum(['string', 'number']).default('string'),
    }).describe('The primary display property'),
    secondaryProperties: z.array(PropertyDefinition).optional()
      .describe('Additional properties to create on the custom object'),
    associateWith: z.array(z.enum(['contacts', 'companies', 'deals', 'tickets'])).optional()
      .describe('Standard objects to associate with'),
  }).optional().describe('Custom object definition (required for create_custom_object)'),
  propertyGroup: z.object({
    name: z.string().min(1).max(100),
    label: z.string().min(1).max(256),
    displayOrder: z.number().int().default(0),
  }).optional().describe('Property group definition (required for create_property_group)'),
  dryRun: z.boolean().default(false)
    .describe('When true, run all validation and return what WOULD happen without making any changes'),
});
type In = z.infer<typeof Input>;

const CreatedItem = z.object({
  type: z.enum(['property', 'custom_object', 'property_group', 'association']),
  name: z.string(),
  objectType: z.string().optional(),
  status: z.enum(['created', 'already_exists', 'skipped', 'error', 'dry_run']),
  propertyId: z.string().optional().describe('HubSpot property ID (for rollback)'),
  error: z.string().optional(),
  suggestion: z.string().optional(),
});

const Output = z.object({
  action: z.string(),
  dryRun: z.boolean(),
  preflight: z.object({
    passed: z.boolean(),
    diagnostics: z.array(z.object({
      property: z.string(),
      severity: z.enum(['error', 'warning']),
      code: z.string(),
      message: z.string(),
      suggestion: z.string().optional(),
    })),
  }),
  impact: z.object({
    objectType: z.string(),
    currentCustomPropertyCount: z.number().optional(),
    propertyLimit: z.number(),
    afterCount: z.number().optional(),
    description: z.string(),
  }).optional(),
  created: z.array(CreatedItem),
  rollback: z.object({
    propertyIds: z.array(z.string()),
    objectSchemaId: z.string().optional(),
    instructions: z.string(),
  }).optional(),
  summary: z.string(),
});
type Out = z.infer<typeof Output>;

// ─── Skill Implementation ───────────────────────────────────────────────────

class CustomFieldsObjectsSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'custom_fields_objects',
    description:
      'Create custom properties (fields), custom objects, and property groups in HubSpot. ' +
      'Performs comprehensive pre-flight validation including reserved-name checks, type/fieldType ' +
      'compatibility, property-limit analysis, and naming-convention enforcement. Supports dry-run mode.',
    hub: 'crm',
    requiredScopes: ['crm.schemas.custom.write', 'crm.objects.custom.write'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  // ─── Main execution ───────────────────────────────────────────────────

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let reqs = 0;
    const created: z.infer<typeof CreatedItem>[] = [];
    const diagnostics: PreflightDiagnostic[] = [];

    try {
      // ── Step 1: Validate object type exists ────────────────────────────
      const objectTypeValid = await this.validateObjectTypeExists(input.objectType, ctx, () => reqs++);
      reqs++;
      if (!objectTypeValid) {
        diagnostics.push({
          property: '_objectType',
          severity: 'error',
          code: 'UNKNOWN_OBJECT_TYPE',
          message: `Object type '${input.objectType}' does not exist in this portal.`,
          suggestion: `Use one of the standard types (contacts, companies, deals, tickets) or verify your custom object API name.`,
        });
        return this.buildResult(input, diagnostics, [], undefined, undefined, start, reqs);
      }

      // ── Route by action ────────────────────────────────────────────────
      switch (input.action) {
        case 'create_properties':
          return await this.handleCreateProperties(input, ctx, start, reqs, created, diagnostics);

        case 'create_custom_object':
          return await this.handleCreateCustomObject(input, ctx, start, reqs, created, diagnostics);

        case 'create_property_group':
          return await this.handleCreatePropertyGroup(input, ctx, start, reqs, created, diagnostics);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await this.auditLog(ctx, input, 'error', msg);
      return this.fail(
        msg.includes('429') ? 'RATE_LIMITED' : 'HUBSPOT_API_ERROR',
        msg,
        msg.includes('429'),
        start,
        reqs,
      );
    }
  }

  // ─── Action handlers ──────────────────────────────────────────────────

  private async handleCreateProperties(
    input: In,
    ctx: SkillContext,
    start: number,
    reqs: number,
    created: z.infer<typeof CreatedItem>[],
    diagnostics: PreflightDiagnostic[],
  ): Promise<SkillResult<Out>> {
    if (!input.properties?.length) {
      return this.fail('INVALID_INPUT', 'properties array is required and must not be empty for create_properties action.', false, start, reqs);
    }

    // ── Fetch existing state ──────────────────────────────────────────
    const { existingProps, existingGroups, customCount } = await this.fetchExistingState(input.objectType, ctx);
    reqs += 2; // properties + groups API calls

    const existingNames = new Set(existingProps.map((p) => p.name));
    const existingGroupNames = new Set(existingGroups.map((g) => g.name));

    // ── Pre-flight checks for each property ───────────────────────────
    for (const prop of input.properties) {
      this.runPropertyPreflightChecks(prop, existingNames, existingGroupNames, diagnostics);
    }

    // Check property limit
    const newCount = input.properties.filter((p) => !existingNames.has(p.name)).length;
    const afterCount = customCount + newCount;
    if (afterCount > HUBSPOT_CUSTOM_PROPERTY_LIMIT) {
      diagnostics.push({
        property: '_limit',
        severity: 'error',
        code: 'PROPERTY_LIMIT_EXCEEDED',
        message: `Adding ${newCount} properties would bring ${input.objectType} to ${afterCount}/${HUBSPOT_CUSTOM_PROPERTY_LIMIT} custom properties, exceeding the limit.`,
        suggestion: `Remove unused properties first. Currently at ${customCount}/${HUBSPOT_CUSTOM_PROPERTY_LIMIT}.`,
      });
    }

    // Check for duplicate names within the input batch itself
    const inputNames = input.properties.map((p) => p.name);
    const dupes = inputNames.filter((n, i) => inputNames.indexOf(n) !== i);
    if (dupes.length > 0) {
      diagnostics.push({
        property: dupes[0],
        severity: 'error',
        code: 'DUPLICATE_IN_BATCH',
        message: `Duplicate property name(s) in input: ${[...new Set(dupes)].join(', ')}`,
      });
    }

    const impact = {
      objectType: input.objectType,
      currentCustomPropertyCount: customCount,
      propertyLimit: HUBSPOT_CUSTOM_PROPERTY_LIMIT,
      afterCount,
      description: `This will add ${newCount} new propert${newCount === 1 ? 'y' : 'ies'} to ${input.objectType} (currently ${customCount}/${HUBSPOT_CUSTOM_PROPERTY_LIMIT} custom properties used).`,
    };

    // ── If errors exist in preflight, stop before executing ──────────
    const hasErrors = diagnostics.some((d) => d.severity === 'error');
    if (hasErrors) {
      return this.buildResult(input, diagnostics, created, impact, undefined, start, reqs);
    }

    // ── Dry-run: report what would happen, don't execute ────────────
    if (input.dryRun) {
      for (const prop of input.properties) {
        const alreadyExists = existingNames.has(prop.name);
        created.push({
          type: 'property',
          name: prop.name,
          objectType: input.objectType,
          status: alreadyExists ? 'already_exists' : 'dry_run',
        });
      }
      return this.buildResult(input, diagnostics, created, impact, undefined, start, reqs);
    }

    // ── Execute creation ────────────────────────────────────────────
    const createdIds: string[] = [];

    for (const prop of input.properties) {
      if (existingNames.has(prop.name)) {
        created.push({ type: 'property', name: prop.name, objectType: input.objectType, status: 'already_exists' });
        continue;
      }

      reqs++;
      try {
        const result = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.properties.coreApi.create(input.objectType, {
            name: prop.name,
            label: prop.label,
            type: prop.type,
            fieldType: prop.fieldType,
            groupName: prop.groupName,
            description: prop.description || '',
            options: prop.options?.map((o, i) => ({
              label: o.label,
              value: o.value,
              displayOrder: o.displayOrder ?? i,
              hidden: false,
            })) || [],
            hasUniqueValue: prop.hasUniqueValue,
            hidden: prop.hidden,
            formField: prop.formField,
          })
        );

        const propertyId = (result as any)?.name || prop.name;
        createdIds.push(propertyId);
        created.push({
          type: 'property',
          name: prop.name,
          objectType: input.objectType,
          status: 'created',
          propertyId,
        });
      } catch (error) {
        const msg = this.extractErrorMessage(error);
        if (msg.includes('already exists') || msg.includes('409')) {
          created.push({ type: 'property', name: prop.name, objectType: input.objectType, status: 'already_exists' });
        } else {
          created.push({
            type: 'property',
            name: prop.name,
            objectType: input.objectType,
            status: 'error',
            error: msg,
            suggestion: this.suggestPropertyFix(msg, prop.name),
          });
        }
      }
    }

    const rollback = createdIds.length > 0
      ? {
          propertyIds: createdIds,
          instructions: `To rollback, delete these properties from ${input.objectType}: ${createdIds.join(', ')}. Use the HubSpot Properties API: DELETE /crm/v3/properties/${input.objectType}/{propertyName}`,
        }
      : undefined;

    await this.auditLog(ctx, input, created.some((c) => c.status === 'error') ? 'partial' : 'success');

    return this.buildResult(input, diagnostics, created, impact, rollback, start, reqs);
  }

  private async handleCreateCustomObject(
    input: In,
    ctx: SkillContext,
    start: number,
    reqs: number,
    created: z.infer<typeof CreatedItem>[],
    diagnostics: PreflightDiagnostic[],
  ): Promise<SkillResult<Out>> {
    if (!input.customObject) {
      return this.fail('INVALID_INPUT', 'customObject is required for create_custom_object action.', false, start, reqs);
    }

    const obj = input.customObject;
    const internalName = obj.name.toLowerCase().replace(/\s+/g, '_');

    // ── Pre-flight: primary property ──────────────────────────────────
    if (!SNAKE_CASE_RE.test(obj.primaryProperty.name)) {
      diagnostics.push({
        property: obj.primaryProperty.name,
        severity: 'warning',
        code: 'NAMING_NOT_SNAKE_CASE',
        message: `Primary property name '${obj.primaryProperty.name}' does not follow snake_case convention.`,
        suggestion: `Rename to '${obj.primaryProperty.name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')}'.`,
      });
    }

    // ── Pre-flight: secondary properties ──────────────────────────────
    if (obj.secondaryProperties) {
      for (const prop of obj.secondaryProperties) {
        this.runPropertyPreflightChecks(prop, new Set(), new Set(), diagnostics);
      }
    }

    // ── Pre-flight: association targets ────────────────────────────────
    if (obj.associateWith) {
      for (const target of obj.associateWith) {
        if (!STANDARD_OBJECT_TYPES.has(target)) {
          diagnostics.push({
            property: `_association:${target}`,
            severity: 'error',
            code: 'INVALID_ASSOCIATION_TARGET',
            message: `Cannot associate with '${target}' — not a recognized standard object.`,
            suggestion: `Valid targets: contacts, companies, deals, tickets.`,
          });
        }
      }
    }

    // ── Cost/limits warning ───────────────────────────────────────────
    diagnostics.push({
      property: '_customObject',
      severity: 'warning',
      code: 'CUSTOM_OBJECT_COST',
      message: `Custom objects count toward your HubSpot plan limit (Starter: ${CUSTOM_OBJECT_TIER_LIMITS.starter}, Pro: ${CUSTOM_OBJECT_TIER_LIMITS.professional}, Enterprise: ${CUSTOM_OBJECT_TIER_LIMITS.enterprise}). Verify your portal's remaining capacity before creating.`,
    });

    // ── Total property count on new object ────────────────────────────
    const totalProps = 1 + (obj.secondaryProperties?.length || 0);
    const impact = {
      objectType: internalName,
      propertyLimit: HUBSPOT_CUSTOM_PROPERTY_LIMIT,
      afterCount: totalProps,
      description: `This will create a new custom object '${obj.name}' with ${totalProps} propert${totalProps === 1 ? 'y' : 'ies'} and ${obj.associateWith?.length || 0} association(s).`,
    };

    const hasErrors = diagnostics.some((d) => d.severity === 'error');
    if (hasErrors) {
      return this.buildResult(input, diagnostics, created, impact, undefined, start, reqs);
    }

    // ── Dry-run ──────────────────────────────────────────────────────
    if (input.dryRun) {
      created.push({ type: 'custom_object', name: obj.name, status: 'dry_run' });
      for (const target of obj.associateWith || []) {
        created.push({ type: 'association', name: `${obj.name} -> ${target}`, status: 'dry_run' });
      }
      return this.buildResult(input, diagnostics, created, impact, undefined, start, reqs);
    }

    // ── Execute creation ────────────────────────────────────────────
    reqs++;
    try {
      const objectDef = {
        name: internalName,
        labels: { singular: obj.name, plural: obj.pluralName || `${obj.name}s` },
        primaryDisplayProperty: obj.primaryProperty.name,
        requiredProperties: [obj.primaryProperty.name],
        properties: [
          {
            name: obj.primaryProperty.name,
            label: obj.primaryProperty.label,
            type: obj.primaryProperty.type,
            fieldType: obj.primaryProperty.type === 'number' ? 'number' : 'text',
            hasUniqueValue: false,
          },
          ...(obj.secondaryProperties || []).map((p) => ({
            name: p.name,
            label: p.label,
            type: p.type,
            fieldType: p.fieldType,
            hasUniqueValue: p.hasUniqueValue,
            description: p.description || '',
            options: p.options?.map((o, i) => ({
              label: o.label,
              value: o.value,
              displayOrder: o.displayOrder ?? i,
              hidden: false,
            })) || [],
          })),
        ],
        associatedObjects: obj.associateWith || [],
      };

      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/crm/v3/schemas',
          body: objectDef,
        })
      );

      const schemaId = (result as any)?.objectTypeId || (result as any)?.id || internalName;
      created.push({ type: 'custom_object', name: obj.name, status: 'created', propertyId: schemaId });

      for (const target of obj.associateWith || []) {
        created.push({ type: 'association', name: `${obj.name} -> ${target}`, status: 'created' });
      }

      const rollback = {
        propertyIds: [],
        objectSchemaId: schemaId,
        instructions: `To rollback, archive this custom object schema: DELETE /crm/v3/schemas/${schemaId}. WARNING: This will delete all records of this type.`,
      };

      await this.auditLog(ctx, input, 'success');
      return this.buildResult(input, diagnostics, created, impact, rollback, start, reqs);
    } catch (error) {
      const msg = this.extractErrorMessage(error);
      created.push({ type: 'custom_object', name: obj.name, status: 'error', error: msg });
      await this.auditLog(ctx, input, 'error', msg);
      return this.buildResult(input, diagnostics, created, impact, undefined, start, reqs);
    }
  }

  private async handleCreatePropertyGroup(
    input: In,
    ctx: SkillContext,
    start: number,
    reqs: number,
    created: z.infer<typeof CreatedItem>[],
    diagnostics: PreflightDiagnostic[],
  ): Promise<SkillResult<Out>> {
    if (!input.propertyGroup) {
      return this.fail('INVALID_INPUT', 'propertyGroup is required for create_property_group action.', false, start, reqs);
    }

    const group = input.propertyGroup;

    // ── Pre-flight: naming ────────────────────────────────────────────
    if (!SNAKE_CASE_RE.test(group.name)) {
      diagnostics.push({
        property: group.name,
        severity: 'warning',
        code: 'GROUP_NAME_NOT_SNAKE_CASE',
        message: `Group name '${group.name}' does not follow snake_case convention.`,
        suggestion: `Use '${group.name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')}' instead.`,
      });
    }

    // ── Check if group already exists ─────────────────────────────────
    let groupExists = false;
    reqs++;
    try {
      const groups = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.properties.groupsApi.getAll(input.objectType)
      );
      groupExists = groups.results.some((g: any) => g.name === group.name);
    } catch {
      // If we can't check, proceed with creation attempt
    }

    if (groupExists) {
      created.push({ type: 'property_group', name: group.name, objectType: input.objectType, status: 'already_exists' });
      return this.buildResult(input, diagnostics, created, undefined, undefined, start, reqs);
    }

    const hasErrors = diagnostics.some((d) => d.severity === 'error');
    if (hasErrors) {
      return this.buildResult(input, diagnostics, created, undefined, undefined, start, reqs);
    }

    // ── Dry-run ──────────────────────────────────────────────────────
    if (input.dryRun) {
      created.push({ type: 'property_group', name: group.name, objectType: input.objectType, status: 'dry_run' });
      return this.buildResult(input, diagnostics, created, undefined, undefined, start, reqs);
    }

    // ── Execute creation ────────────────────────────────────────────
    reqs++;
    try {
      await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.properties.groupsApi.create(input.objectType, {
          name: group.name,
          label: group.label,
          displayOrder: group.displayOrder,
        })
      );
      created.push({ type: 'property_group', name: group.name, objectType: input.objectType, status: 'created' });
      await this.auditLog(ctx, input, 'success');
    } catch (error) {
      const msg = this.extractErrorMessage(error);
      created.push({ type: 'property_group', name: group.name, objectType: input.objectType, status: 'error', error: msg });
      await this.auditLog(ctx, input, 'error', msg);
    }

    return this.buildResult(input, diagnostics, created, undefined, undefined, start, reqs);
  }

  // ─── Pre-flight validation ────────────────────────────────────────────

  /**
   * Runs all pre-flight checks for a single property definition and appends
   * any diagnostics to the provided array.
   */
  private runPropertyPreflightChecks(
    prop: z.infer<typeof PropertyDefinition>,
    existingNames: Set<string>,
    existingGroupNames: Set<string>,
    diagnostics: PreflightDiagnostic[],
  ): void {
    // 1. Reserved name check
    if (RESERVED_PROPERTY_NAMES.has(prop.name)) {
      diagnostics.push({
        property: prop.name,
        severity: 'error',
        code: 'RESERVED_NAME',
        message: `'${prop.name}' is a HubSpot reserved property name and cannot be used.`,
        suggestion: `Prefix with your company/project abbreviation, e.g., 'acme_${prop.name}'.`,
      });
    }

    // 2. Reserved prefix check
    for (const prefix of RESERVED_PREFIXES) {
      if (prop.name.startsWith(prefix)) {
        diagnostics.push({
          property: prop.name,
          severity: 'error',
          code: 'RESERVED_PREFIX',
          message: `Property name '${prop.name}' uses reserved prefix '${prefix}'. HubSpot reserves this namespace for system properties.`,
          suggestion: `Remove the '${prefix}' prefix or use a custom prefix like 'custom_'.`,
        });
        break; // Only report the first matching prefix
      }
    }

    // 3. Type/fieldType compatibility
    const allowedFieldTypes = TYPE_FIELDTYPE_MATRIX[prop.type];
    if (allowedFieldTypes && !allowedFieldTypes.has(prop.fieldType)) {
      diagnostics.push({
        property: prop.name,
        severity: 'error',
        code: 'TYPE_FIELDTYPE_MISMATCH',
        message: `type '${prop.type}' is not compatible with fieldType '${prop.fieldType}'.`,
        suggestion: `Valid fieldTypes for '${prop.type}': ${[...allowedFieldTypes].join(', ')}.`,
      });
    }

    // 4. Enumeration options validation
    if (prop.type === 'enumeration' || ['select', 'radio', 'checkbox'].includes(prop.fieldType)) {
      if (!prop.options || prop.options.length === 0) {
        diagnostics.push({
          property: prop.name,
          severity: 'error',
          code: 'MISSING_OPTIONS',
          message: `Property '${prop.name}' uses enumeration type or select/radio/checkbox fieldType but has no options defined.`,
          suggestion: `Provide an 'options' array with at least one {label, value} entry.`,
        });
      } else {
        // Check for duplicate option values
        const optionValues = prop.options.map((o) => o.value);
        const uniqueValues = new Set(optionValues);
        if (uniqueValues.size !== optionValues.length) {
          const duplicateValues = optionValues.filter((v, i) => optionValues.indexOf(v) !== i);
          diagnostics.push({
            property: prop.name,
            severity: 'error',
            code: 'DUPLICATE_OPTION_VALUES',
            message: `Property '${prop.name}' has duplicate option values: ${[...new Set(duplicateValues)].join(', ')}.`,
            suggestion: `Ensure all option values are unique within the property.`,
          });
        }

        // Check for duplicate option labels
        const optionLabels = prop.options.map((o) => o.label);
        const uniqueLabels = new Set(optionLabels);
        if (uniqueLabels.size !== optionLabels.length) {
          diagnostics.push({
            property: prop.name,
            severity: 'warning',
            code: 'DUPLICATE_OPTION_LABELS',
            message: `Property '${prop.name}' has duplicate option labels. While allowed, this may confuse users in the UI.`,
          });
        }
      }
    }

    // 5. Non-enumeration type should not have options
    if (prop.type !== 'enumeration' && !['select', 'radio', 'checkbox'].includes(prop.fieldType) && prop.options && prop.options.length > 0) {
      diagnostics.push({
        property: prop.name,
        severity: 'warning',
        code: 'UNNECESSARY_OPTIONS',
        message: `Property '${prop.name}' has options defined but type '${prop.type}' / fieldType '${prop.fieldType}' does not use them. Options will be ignored.`,
      });
    }

    // 6. Snake_case naming convention
    if (!SNAKE_CASE_RE.test(prop.name)) {
      diagnostics.push({
        property: prop.name,
        severity: 'warning',
        code: 'NAMING_NOT_SNAKE_CASE',
        message: `Property name '${prop.name}' does not follow strict snake_case convention.`,
        suggestion: `Consider renaming to '${prop.name.replace(/([A-Z])/g, '_$1').toLowerCase().replace(/[^a-z0-9_]/g, '').replace(/_+/g, '_').replace(/^_/, '')}'.`,
      });
    }

    // 7. Already exists check
    if (existingNames.has(prop.name)) {
      diagnostics.push({
        property: prop.name,
        severity: 'warning',
        code: 'ALREADY_EXISTS',
        message: `Property '${prop.name}' already exists on this object type. It will be skipped.`,
      });
    }

    // 8. Group name existence check
    if (existingGroupNames.size > 0 && !existingGroupNames.has(prop.groupName)) {
      diagnostics.push({
        property: prop.name,
        severity: 'warning',
        code: 'GROUP_NOT_FOUND',
        message: `Property group '${prop.groupName}' does not exist on this object type. HubSpot may reject the property or use a default group.`,
        suggestion: `Create the group first using create_property_group, or use an existing group.`,
      });
    }
  }

  // ─── Helpers ──────────────────────────────────────────────────────────

  /**
   * Check whether the given object type exists in the portal (standard or custom).
   */
  private async validateObjectTypeExists(
    objectType: string,
    ctx: SkillContext,
    incrementReqs: () => void,
  ): Promise<boolean> {
    if (STANDARD_OBJECT_TYPES.has(objectType)) {
      return true;
    }
    // For custom objects, attempt to fetch properties — if it 404s, the type doesn't exist.
    incrementReqs();
    try {
      await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.properties.coreApi.getAll(objectType)
      );
      return true;
    } catch (error) {
      const msg = this.extractErrorMessage(error);
      if (msg.includes('404') || msg.includes('not found') || msg.includes('OBJECT_TYPE_NOT_FOUND')) {
        return false;
      }
      // If it's a different error (permissions, etc.), assume it exists to avoid false negatives
      return true;
    }
  }

  /**
   * Fetch existing properties and groups for an object type.
   * Returns both the full list and a count of custom-only properties.
   */
  private async fetchExistingState(
    objectType: string,
    ctx: SkillContext,
  ): Promise<{
    existingProps: Array<{ name: string; type: string; label: string }>;
    existingGroups: Array<{ name: string }>;
    customCount: number;
  }> {
    const [propsResponse, groupsResponse] = await Promise.all([
      ctx.rateLimiter.add(() => ctx.hubspotClient.crm.properties.coreApi.getAll(objectType)),
      ctx.rateLimiter.add(() => ctx.hubspotClient.crm.properties.groupsApi.getAll(objectType)),
    ]);

    const existingProps = propsResponse.results.map((p: any) => ({
      name: p.name,
      type: p.type,
      label: p.label,
    }));

    const existingGroups = groupsResponse.results.map((g: any) => ({
      name: g.name,
    }));

    // Custom properties don't start with hs_ and aren't in the reserved set
    const customCount = existingProps.filter(
      (p) => !RESERVED_PREFIXES.some((prefix) => p.name.startsWith(prefix)) && !RESERVED_PROPERTY_NAMES.has(p.name)
    ).length;

    return { existingProps, existingGroups, customCount };
  }

  /**
   * Build the standardized output result with preflight, impact, and rollback info.
   */
  private buildResult(
    input: In,
    diagnostics: PreflightDiagnostic[],
    created: z.infer<typeof CreatedItem>[],
    impact: Out['impact'],
    rollback: Out['rollback'],
    start: number,
    reqs: number,
  ): SkillResult<Out> {
    const hasErrors = diagnostics.some((d) => d.severity === 'error');
    const successCount = created.filter((c) => c.status === 'created').length;
    const existsCount = created.filter((c) => c.status === 'already_exists').length;
    const errorCount = created.filter((c) => c.status === 'error').length;
    const dryRunCount = created.filter((c) => c.status === 'dry_run').length;

    let summary: string;
    if (hasErrors) {
      summary = `Blocked by ${diagnostics.filter((d) => d.severity === 'error').length} pre-flight error(s). No changes were made. Review diagnostics and fix before retrying.`;
    } else if (input.dryRun) {
      summary = `Dry run complete: ${dryRunCount} would be created, ${existsCount} already exist. ${diagnostics.filter((d) => d.severity === 'warning').length} warning(s).`;
    } else {
      summary = `${successCount} created, ${existsCount} already existed, ${errorCount} error(s).`;
      if (diagnostics.filter((d) => d.severity === 'warning').length > 0) {
        summary += ` ${diagnostics.filter((d) => d.severity === 'warning').length} warning(s) — review diagnostics.`;
      }
    }

    const data: Out = {
      action: input.action,
      dryRun: input.dryRun,
      preflight: {
        passed: !hasErrors,
        diagnostics,
      },
      ...(impact && { impact }),
      created,
      ...(rollback && { rollback }),
      summary,
    };

    if (hasErrors) {
      return this.fail(
        'PREFLIGHT_FAILED',
        summary,
        false,
        start,
        reqs,
      );
    }

    return this.success(data, start, reqs);
  }

  /**
   * Suggest a fix based on common HubSpot API error patterns.
   */
  private suggestPropertyFix(errorMsg: string, propertyName: string): string {
    const lower = errorMsg.toLowerCase();
    if (lower.includes('permission') || lower.includes('scope')) {
      return 'Ensure the API key/token has crm.schemas.custom.write scope.';
    }
    if (lower.includes('invalid option') || lower.includes('options')) {
      return `Check that option values for '${propertyName}' are non-empty strings without special characters.`;
    }
    if (lower.includes('group') && lower.includes('not found')) {
      return `The specified property group does not exist. Create it first with create_property_group.`;
    }
    if (lower.includes('type') || lower.includes('field')) {
      return `Verify the type/fieldType combination is valid. See HubSpot docs for allowed pairings.`;
    }
    if (lower.includes('limit') || lower.includes('maximum')) {
      return `Property limit reached. Delete unused custom properties to free up capacity.`;
    }
    return `Review the HubSpot API error and correct the property definition for '${propertyName}'.`;
  }

  private extractErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      // HubSpot client sometimes nests the real message in response body
      const anyErr = error as any;
      if (anyErr.body?.message) return anyErr.body.message;
      if (anyErr.response?.body?.message) return anyErr.response.body.message;
      return error.message;
    }
    return String(error);
  }

  private async auditLog(
    ctx: SkillContext,
    input: In,
    result: string,
    error?: string,
  ): Promise<void> {
    await ctx.auditLogger.log({
      user: ctx.user,
      action: 'custom_fields_objects',
      target: `schema:${input.objectType}`,
      input: { action: input.action, dryRun: input.dryRun, count: input.properties?.length ?? 1 },
      result,
      ...(error && { error }),
    });
  }
}

export default new CustomFieldsObjectsSkill();
