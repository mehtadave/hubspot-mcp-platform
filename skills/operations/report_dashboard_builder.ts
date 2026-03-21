import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';

// ─── Constants: HubSpot Platform Limits & Rules ─────────────────────────────

const LIMITS = {
  /** Maximum reports on a single dashboard before performance degrades. */
  MAX_REPORTS_PER_DASHBOARD: 10,
  /** Maximum groups in a pie/donut chart before it becomes unreadable. */
  MAX_PIE_CHART_GROUPS: 8,
  /** Maximum date range span (in days) before HubSpot query performance degrades. */
  MAX_DATE_RANGE_DAYS: 730,
  /** Report name max length enforced by the API. */
  MAX_REPORT_NAME_LENGTH: 256,
  /** Dashboard name max length. */
  MAX_DASHBOARD_NAME_LENGTH: 256,
} as const;

// ─── Valid Cross-Object Join Paths ──────────────────────────────────────────

/**
 * HubSpot only supports specific association paths between objects.
 * Each key is a primary object; the value is the set of objects it can join to.
 */
const VALID_JOIN_PATHS: Record<string, Set<string>> = {
  contacts: new Set(['companies', 'deals', 'tickets', 'feedback_submissions', 'line_items']),
  companies: new Set(['contacts', 'deals', 'tickets']),
  deals: new Set(['contacts', 'companies', 'line_items', 'tickets', 'products']),
  tickets: new Set(['contacts', 'companies', 'deals']),
  line_items: new Set(['deals', 'products']),
  products: new Set(['line_items', 'deals']),
  feedback_submissions: new Set(['contacts']),
};

// ─── Aggregation Compatibility ──────────────────────────────────────────────

/** Aggregation functions that require numeric property types. */
const NUMERIC_ONLY_AGGREGATIONS = new Set(['sum', 'avg', 'min', 'max']);

/** Aggregation functions that work on any property type. */
const UNIVERSAL_AGGREGATIONS = new Set(['count', 'distinct_count', 'none']);

/** Property types considered numeric for aggregation validation. */
const NUMERIC_PROPERTY_TYPES = new Set(['number', 'calculation_equation', 'calculation_rollup']);

/** Property types that are unsuitable for groupBy (free-text fields). */
const UNGROUPABLE_PROPERTY_TYPES = new Set(['string', 'phone_number', 'html', 'json']);

/** Property types that represent time-based data. */
const TIME_PROPERTY_TYPES = new Set(['date', 'datetime']);

// ─── Generic Report Name Patterns ───────────────────────────────────────────

const GENERIC_NAME_PATTERNS = [
  /^report\s*\d*$/i,
  /^untitled/i,
  /^new\s+report/i,
  /^my\s+report/i,
  /^test\s*\d*$/i,
  /^copy\s+of/i,
  /^chart\s*\d*$/i,
];

// ─── Scopes Required Per Data Source ────────────────────────────────────────

const SCOPES_BY_OBJECT: Record<string, string[]> = {
  contacts: ['crm.objects.contacts.read'],
  companies: ['crm.objects.companies.read'],
  deals: ['crm.objects.deals.read'],
  tickets: ['tickets'],
  line_items: ['crm.objects.line_items.read'],
  products: ['e-commerce'],
  feedback_submissions: ['crm.objects.feedback_submissions.read'],
};

// ─── Schemas ────────────────────────────────────────────────────────────────

const CrmObjectType = z.enum([
  'contacts', 'companies', 'deals', 'tickets',
  'line_items', 'products', 'feedback_submissions',
]);
type CrmObject = z.infer<typeof CrmObjectType>;

const ReportFieldSchema = z.object({
  property: z.string().min(1).describe('Property internal name'),
  aggregation: z.enum(['count', 'sum', 'avg', 'min', 'max', 'distinct_count', 'none']).default('none'),
  label: z.string().optional().describe('Custom display label'),
});

const ReportFilterSchema = z.object({
  property: z.string().min(1),
  operator: z.enum([
    'EQ', 'NEQ', 'GT', 'LT', 'GTE', 'LTE', 'CONTAINS', 'NOT_CONTAINS',
    'IS_KNOWN', 'IS_UNKNOWN', 'BETWEEN', 'IN',
  ]),
  value: z.string().optional(),
  values: z.array(z.string()).optional(),
});

const VisualizationType = z.enum([
  'table', 'bar_chart', 'line_chart', 'pie_chart', 'donut_chart',
  'area_chart', 'number', 'funnel_chart', 'pivot_table',
]);

const ReportDefinition = z.object({
  name: z.string().min(1).max(LIMITS.MAX_REPORT_NAME_LENGTH).describe('Report name'),
  type: z.enum([
    'single_object', 'cross_object', 'funnel', 'attribution', 'custom',
  ]).describe('Report type'),
  dataSource: z.object({
    primaryObject: CrmObjectType.describe('Primary CRM object'),
    joinedObjects: z.array(CrmObjectType).optional()
      .describe('Additional objects to join (for cross_object reports)'),
  }),
  fields: z.array(ReportFieldSchema).min(1).describe('Fields to include in the report'),
  filters: z.array(ReportFilterSchema).optional().describe('Report filters'),
  groupBy: z.array(z.string()).optional().describe('Properties to group by'),
  sortBy: z.object({
    property: z.string().min(1),
    direction: z.enum(['ASC', 'DESC']).default('DESC'),
  }).optional(),
  dateRange: z.enum([
    'this_week', 'this_month', 'this_quarter', 'this_year',
    'last_week', 'last_month', 'last_quarter', 'last_year',
    'last_7_days', 'last_30_days', 'last_90_days', 'last_365_days',
    'all_time', 'custom',
  ]).default('last_30_days'),
  customDateRange: z.object({
    start: z.string().describe('ISO 8601 date string'),
    end: z.string().describe('ISO 8601 date string'),
  }).optional(),
  visualization: VisualizationType.default('table').describe('Chart type'),
  limit: z.number().int().min(1).max(10000).default(100),
});
type ReportDef = z.infer<typeof ReportDefinition>;

const DashboardDefinition = z.object({
  name: z.string().min(1).max(LIMITS.MAX_DASHBOARD_NAME_LENGTH).describe('Dashboard name'),
  description: z.string().optional(),
  visibility: z.enum(['private', 'team', 'everyone']).default('everyone'),
  layout: z.enum(['auto', 'single_column', 'two_column', 'grid']).default('auto'),
});

const Input = z.object({
  action: z.enum(['create_report', 'create_dashboard', 'create_both']).describe('What to create'),
  dashboard: DashboardDefinition.optional()
    .describe('Dashboard definition (required for create_dashboard and create_both)'),
  reports: z.array(ReportDefinition).min(1).describe('Reports to create'),
  dryRun: z.boolean().default(false).describe(
    'If true, runs all validations and pre-flight checks but does NOT create anything. Returns what WOULD happen.',
  ),
});
type In = z.infer<typeof Input>;

// ─── Warning & Validation Types ─────────────────────────────────────────────

const WarningSchema = z.object({
  code: z.string(),
  message: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
  reportIndex: z.number().optional().describe('Which report triggered this warning (0-indexed)'),
});
type Warning = z.infer<typeof WarningSchema>;

const FieldMappingSchema = z.object({
  property: z.string(),
  aggregation: z.string(),
  label: z.string(),
  propertyType: z.string().optional(),
  valid: z.boolean(),
});

const ReportPreviewSchema = z.object({
  name: z.string(),
  type: z.string(),
  dataSource: z.string(),
  joinedObjects: z.array(z.string()),
  visualization: z.string(),
  fieldMappings: z.array(FieldMappingSchema),
  groupByFields: z.array(z.string()),
  dateRange: z.string(),
  suggestedName: z.string().optional().describe('Suggested name if original was generic'),
});

const DashboardLayoutSchema = z.object({
  rows: z.array(z.object({
    type: z.enum(['kpi_row', 'chart_row', 'table_row', 'mixed_row']),
    reportIndices: z.array(z.number()),
    columns: z.number(),
  })),
  totalReports: z.number(),
  optimizedLayout: z.string(),
});

const RollbackInfoSchema = z.object({
  reportIds: z.array(z.string()),
  dashboardId: z.string().optional(),
  deleteEndpoints: z.array(z.string()),
  createdAt: z.string(),
});

const Output = z.object({
  dashboard: z.object({
    dashboardId: z.string(),
    name: z.string(),
    portalUrl: z.string(),
  }).nullable(),
  reports: z.array(z.object({
    reportId: z.string(),
    name: z.string(),
    status: z.string(),
    visualization: z.string(),
    portalUrl: z.string(),
  })),
  summary: z.string(),
  dryRun: z.boolean(),
  warnings: z.array(WarningSchema),
  reportPreviews: z.array(ReportPreviewSchema).optional()
    .describe('Detailed report definitions with field mappings (always present in dryRun)'),
  dashboardLayout: DashboardLayoutSchema.optional()
    .describe('Optimized dashboard layout preview'),
  validationReport: z.object({
    totalChecks: z.number(),
    passed: z.number(),
    failed: z.number(),
    details: z.array(z.string()),
  }).optional(),
  rollback: RollbackInfoSchema.optional().describe('Information needed to undo this action'),
});
type Out = z.infer<typeof Output>;

// ─── Pre-flight Result ──────────────────────────────────────────────────────

interface PreflightResult {
  errors: Array<{ code: string; message: string; fix: string; reportIndex?: number }>;
  warnings: Warning[];
  reportPreviews: Array<z.infer<typeof ReportPreviewSchema>>;
  dashboardLayout?: z.infer<typeof DashboardLayoutSchema>;
  requestCount: number;
  /** Maps objectType -> propertyName -> { type, label, fieldType } for validated properties. */
  propertyMeta: Map<string, Map<string, PropertyMeta>>;
}

interface PropertyMeta {
  type: string;
  label: string;
  fieldType: string;
  options: string[];
}

// ─── Skill Implementation ───────────────────────────────────────────────────

class ReportDashboardBuilderSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'report_dashboard_builder',
    description:
      'Build custom reports and dashboards in HubSpot. Create single-object, cross-object, funnel, and attribution ' +
      'reports with custom fields, filters, grouping, date ranges, and visualizations (tables, charts, pivots). ' +
      'Assemble reports into dashboards with configurable layouts and permissions. Includes dry-run mode, ' +
      'pre-flight validation, field compatibility checks, cross-object join validation, and layout optimization.',
    hub: 'operations',
    requiredScopes: ['analytics.read', 'reports.write'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  // ─── Main Execution ─────────────────────────────────────────────────────

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let totalRequests = 0;
    const portalId = process.env.HUBSPOT_PORTAL_ID || 'unknown';

    try {
      // ── Step 1: Validate dashboard definition if needed ──────────────
      if (input.action !== 'create_report' && !input.dashboard) {
        return this.fail(
          'MISSING_DASHBOARD_DEFINITION',
          `Action "${input.action}" requires a dashboard definition, but none was provided.`,
          false,
          start,
          totalRequests,
        );
      }

      // ── Step 2: Run all pre-flight checks ────────────────────────────
      const preflight = await this.runPreflightChecks(input, ctx);
      totalRequests += preflight.requestCount;

      // If pre-flight found hard errors, stop immediately
      if (preflight.errors.length > 0) {
        const errorSummary = preflight.errors
          .map((e) => {
            const loc = e.reportIndex !== undefined ? ` (report #${e.reportIndex + 1})` : '';
            return `[${e.code}]${loc} ${e.message}\n  Fix: ${e.fix}`;
          })
          .join('\n\n');

        return this.fail(
          'PREFLIGHT_VALIDATION_FAILED',
          `Cannot proceed — ${preflight.errors.length} issue(s) found:\n\n${errorSummary}`,
          false,
          start,
          totalRequests,
        );
      }

      // ── Step 3: Dry-run mode — return what WOULD happen ──────────────
      if (input.dryRun) {
        const checkCount = this.countPreflightChecks(preflight);
        return this.success(
          {
            dashboard: input.dashboard
              ? { dashboardId: 'DRY_RUN', name: input.dashboard.name, portalUrl: `https://app.hubspot.com/reports-dashboard/${portalId}` }
              : null,
            reports: input.reports.map((r, i) => ({
              reportId: 'DRY_RUN',
              name: preflight.reportPreviews[i]?.suggestedName || r.name,
              status: 'not_created',
              visualization: r.visualization,
              portalUrl: `https://app.hubspot.com/reports/${portalId}`,
            })),
            summary: `Dry run complete: ${input.reports.length} report(s) validated${input.dashboard ? `, dashboard "${input.dashboard.name}" layout previewed` : ''}. ${preflight.warnings.length} warning(s).`,
            dryRun: true,
            warnings: preflight.warnings,
            reportPreviews: preflight.reportPreviews,
            dashboardLayout: preflight.dashboardLayout,
            validationReport: {
              totalChecks: checkCount,
              passed: checkCount - preflight.errors.length,
              failed: preflight.errors.length,
              details: [
                ...preflight.errors.map((e) => `FAIL: [${e.code}] ${e.message}`),
                ...preflight.warnings.map((w) => `WARN: [${w.code}] ${w.message}`),
                checkCount - preflight.errors.length - preflight.warnings.length > 0
                  ? `${checkCount - preflight.errors.length - preflight.warnings.length} check(s) passed silently.`
                  : '',
              ].filter(Boolean),
            },
          },
          start,
          totalRequests,
        );
      }

      // ── Step 4: Create reports ───────────────────────────────────────
      const createdReports: Out['reports'] = [];
      const createdReportIds: string[] = [];

      for (let i = 0; i < input.reports.length; i++) {
        const reportDef = input.reports[i];
        totalRequests++;
        try {
          const reportBody = this.buildReportBody(reportDef);
          const result = await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.apiRequest({
              method: 'POST',
              path: '/analytics/v2/reports',
              body: reportBody,
            }),
          );
          const data = await (result as Response).json() as { id: string; name: string; state: string };
          createdReportIds.push(data.id);
          createdReports.push({
            reportId: data.id,
            name: data.name || reportDef.name,
            status: data.state || 'created',
            visualization: reportDef.visualization,
            portalUrl: `https://app.hubspot.com/reports/${portalId}/report/${data.id}`,
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          createdReports.push({
            reportId: 'error',
            name: reportDef.name,
            status: `error: ${msg}`,
            visualization: reportDef.visualization,
            portalUrl: '',
          });
        }
      }

      // ── Step 5: Create dashboard if requested ────────────────────────
      let dashboard: Out['dashboard'] = null;
      let dashboardId: string | undefined;

      if (input.action !== 'create_report' && input.dashboard) {
        const successfulReportIds = createdReports
          .filter((r) => r.reportId !== 'error')
          .map((r) => r.reportId);

        if (successfulReportIds.length === 0 && input.action === 'create_both') {
          return this.fail(
            'NO_REPORTS_FOR_DASHBOARD',
            'All reports failed to create. Cannot create a dashboard with no reports.',
            false,
            start,
            totalRequests,
          );
        }

        totalRequests++;
        try {
          const dashResult = await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.apiRequest({
              method: 'POST',
              path: '/analytics/v2/dashboards',
              body: {
                name: input.dashboard.name,
                description: input.dashboard.description || '',
                visibility: input.dashboard.visibility,
                reportIds: successfulReportIds,
              },
            }),
          );
          const dashData = await (dashResult as Response).json() as { id: string; name: string };
          dashboardId = dashData.id;
          dashboard = {
            dashboardId: dashData.id,
            name: dashData.name || input.dashboard.name,
            portalUrl: `https://app.hubspot.com/reports-dashboard/${portalId}/${dashData.id}`,
          };
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          const enriched = this.enrichApiError(msg, 'dashboard', input.dashboard.name);
          return this.fail(enriched.code, enriched.message, enriched.retryable, start, totalRequests);
        }
      }

      // ── Step 6: Audit log ────────────────────────────────────────────
      const successCount = createdReports.filter((r) => r.reportId !== 'error').length;

      await ctx.auditLogger.log({
        user: ctx.user,
        action: 'report_dashboard_builder',
        target: dashboard ? `dashboard:${dashboard.dashboardId}` : `reports:${successCount}`,
        input: {
          action: input.action,
          reportCount: input.reports.length,
          successCount,
          dryRun: false,
          warningCount: preflight.warnings.length,
        },
        result: 'success',
      });

      // ── Step 7: Return result with rollback context ──────────────────
      const checkCount = this.countPreflightChecks(preflight);
      const deleteEndpoints: string[] = [
        ...createdReportIds.map((id) => `/analytics/v2/reports/${id}`),
        ...(dashboardId ? [`/analytics/v2/dashboards/${dashboardId}`] : []),
      ];

      return this.success(
        {
          dashboard,
          reports: createdReports,
          summary: `${successCount}/${input.reports.length} report(s) created${dashboard ? `, dashboard "${dashboard.name}" created` : ''}. ${preflight.warnings.length} warning(s).`,
          dryRun: false,
          warnings: preflight.warnings,
          reportPreviews: preflight.reportPreviews,
          dashboardLayout: preflight.dashboardLayout,
          validationReport: {
            totalChecks: checkCount,
            passed: checkCount,
            failed: 0,
            details: preflight.warnings.map((w) => `WARN: [${w.code}] ${w.message}`),
          },
          rollback: {
            reportIds: createdReportIds,
            dashboardId,
            deleteEndpoints,
            createdAt: new Date().toISOString(),
          },
        },
        start,
        totalRequests,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const enriched = this.enrichApiError(msg, 'report', 'unknown');
      return this.fail(enriched.code, enriched.message, enriched.retryable, start, totalRequests);
    }
  }

  // ─── Pre-flight Checks ──────────────────────────────────────────────────

  private async runPreflightChecks(input: In, ctx: SkillContext): Promise<PreflightResult> {
    const errors: PreflightResult['errors'] = [];
    const warnings: Warning[] = [];
    let requestCount = 0;
    const propertyMeta: Map<string, Map<string, PropertyMeta>> = new Map();

    // ── Fetch property definitions for all referenced object types ────
    const objectTypes = new Set<CrmObject>();
    for (const report of input.reports) {
      objectTypes.add(report.dataSource.primaryObject);
      if (report.dataSource.joinedObjects) {
        for (const obj of report.dataSource.joinedObjects) {
          objectTypes.add(obj);
        }
      }
    }

    for (const objType of objectTypes) {
      try {
        requestCount++;
        const response = await ctx.hubspotClient.crm.properties.coreApi.getAll(objType);
        const propsMap = new Map<string, PropertyMeta>();
        for (const p of response.results) {
          propsMap.set(p.name, {
            type: p.type,
            label: p.label,
            fieldType: p.fieldType,
            options: p.options?.map((o) => o.value) || [],
          });
        }
        propertyMeta.set(objType, propsMap);
      } catch {
        warnings.push({
          code: 'PROPERTY_FETCH_FAILED',
          message: `Could not fetch property definitions for "${objType}". Property validation will be skipped for this object type.`,
          severity: 'warning',
        });
      }
    }

    // ── Per-report validation ────────────────────────────────────────
    const reportPreviews: PreflightResult['reportPreviews'] = [];

    for (let i = 0; i < input.reports.length; i++) {
      const report = input.reports[i];
      const primaryProps = propertyMeta.get(report.dataSource.primaryObject);

      // Check 1: Report naming conventions
      this.validateReportName(report.name, report, i, warnings);

      // Check 2: Cross-object join validation
      if (report.type === 'cross_object' && report.dataSource.joinedObjects?.length) {
        this.validateJoinPaths(report.dataSource.primaryObject, report.dataSource.joinedObjects, i, errors);
      } else if (report.type === 'cross_object' && !report.dataSource.joinedObjects?.length) {
        errors.push({
          code: 'CROSS_OBJECT_NO_JOINS',
          message: `Report "${report.name}" is type "cross_object" but has no joinedObjects specified.`,
          fix: 'Add at least one object to joinedObjects, or change the report type to "single_object".',
          reportIndex: i,
        });
      }

      // Check 3: Validate fields exist on the primary object
      const fieldMappings: Array<z.infer<typeof FieldMappingSchema>> = [];

      for (const field of report.fields) {
        const propInfo = primaryProps?.get(field.property);
        const valid = propInfo !== undefined || !primaryProps;

        fieldMappings.push({
          property: field.property,
          aggregation: field.aggregation,
          label: field.label || propInfo?.label || field.property,
          propertyType: propInfo?.type,
          valid,
        });

        if (primaryProps && !propInfo) {
          errors.push({
            code: 'PROPERTY_NOT_FOUND',
            message: `Property "${field.property}" does not exist on "${report.dataSource.primaryObject}".`,
            fix: `Use the list_properties skill to find valid properties for ${report.dataSource.primaryObject}, or create the property first.`,
            reportIndex: i,
          });
          continue;
        }

        // Check 4: Aggregation-type compatibility
        if (propInfo && NUMERIC_ONLY_AGGREGATIONS.has(field.aggregation)) {
          if (!NUMERIC_PROPERTY_TYPES.has(propInfo.type)) {
            errors.push({
              code: 'INVALID_AGGREGATION_FOR_TYPE',
              message: `Cannot use "${field.aggregation}" on property "${field.property}" (type: ${propInfo.type}). Numeric aggregations (sum, avg, min, max) require a number property.`,
              fix: `Change the aggregation to "count" or "distinct_count", or choose a numeric property instead.`,
              reportIndex: i,
            });
          }
        }
      }

      // Check 5: Validate groupBy fields
      if (report.groupBy?.length) {
        for (const groupProp of report.groupBy) {
          const propInfo = primaryProps?.get(groupProp);

          if (primaryProps && !propInfo) {
            errors.push({
              code: 'GROUPBY_PROPERTY_NOT_FOUND',
              message: `groupBy property "${groupProp}" does not exist on "${report.dataSource.primaryObject}".`,
              fix: `Use the list_properties skill to find valid properties for ${report.dataSource.primaryObject}.`,
              reportIndex: i,
            });
          } else if (propInfo && UNGROUPABLE_PROPERTY_TYPES.has(propInfo.type)) {
            warnings.push({
              code: 'GROUPBY_FREETEXT_FIELD',
              message: `groupBy field "${groupProp}" is a free-text property (type: ${propInfo.type}). Grouping by free-text fields produces too many unique groups and results in an unreadable report.`,
              severity: 'critical',
              reportIndex: i,
            });
          }
        }
      }

      // Check 6: Validate filter properties exist
      if (report.filters?.length) {
        for (const filter of report.filters) {
          const propInfo = primaryProps?.get(filter.property);
          if (primaryProps && !propInfo) {
            errors.push({
              code: 'FILTER_PROPERTY_NOT_FOUND',
              message: `Filter property "${filter.property}" does not exist on "${report.dataSource.primaryObject}".`,
              fix: `Use the list_properties skill to find valid properties for ${report.dataSource.primaryObject}.`,
              reportIndex: i,
            });
          }
        }
      }

      // Check 7: Validate sortBy property exists
      if (report.sortBy) {
        const propInfo = primaryProps?.get(report.sortBy.property);
        if (primaryProps && !propInfo) {
          errors.push({
            code: 'SORTBY_PROPERTY_NOT_FOUND',
            message: `sortBy property "${report.sortBy.property}" does not exist on "${report.dataSource.primaryObject}".`,
            fix: `Use a property that exists on ${report.dataSource.primaryObject}, or remove the sortBy.`,
            reportIndex: i,
          });
        }
      }

      // Check 8: Date range validation
      this.validateDateRange(report, i, errors, warnings);

      // Check 9: Visualization-data compatibility
      this.validateVisualizationCompatibility(report, i, primaryProps, warnings);

      // Check 10: Permission/scope checks
      this.validateRequiredScopes(report, i, ctx, warnings);

      // Build preview
      const suggestedName = this.suggestReportName(report);
      reportPreviews.push({
        name: report.name,
        type: report.type,
        dataSource: report.dataSource.primaryObject,
        joinedObjects: report.dataSource.joinedObjects || [],
        visualization: report.visualization,
        fieldMappings,
        groupByFields: report.groupBy || [],
        dateRange: report.dateRange === 'custom' && report.customDateRange
          ? `${report.customDateRange.start} to ${report.customDateRange.end}`
          : report.dateRange,
        suggestedName: suggestedName !== report.name ? suggestedName : undefined,
      });
    }

    // ── Dashboard-level validation ───────────────────────────────────
    let dashboardLayout: PreflightResult['dashboardLayout'] | undefined;

    if (input.dashboard) {
      // Check 11: Dashboard report count
      if (input.reports.length > LIMITS.MAX_REPORTS_PER_DASHBOARD) {
        warnings.push({
          code: 'TOO_MANY_DASHBOARD_REPORTS',
          message: `Dashboard has ${input.reports.length} reports, which exceeds the recommended maximum of ${LIMITS.MAX_REPORTS_PER_DASHBOARD}. This may cause slow load times and a poor user experience.`,
          severity: 'warning',
        });
      }

      // Check 12: Compute optimized layout
      dashboardLayout = this.computeDashboardLayout(input.reports);
    }

    return {
      errors,
      warnings,
      reportPreviews,
      dashboardLayout,
      requestCount,
      propertyMeta,
    };
  }

  // ─── Report Name Validation ─────────────────────────────────────────────

  private validateReportName(
    name: string,
    report: ReportDef,
    reportIndex: number,
    warnings: Warning[],
  ): void {
    for (const pattern of GENERIC_NAME_PATTERNS) {
      if (pattern.test(name.trim())) {
        const suggested = this.suggestReportName(report);
        warnings.push({
          code: 'GENERIC_REPORT_NAME',
          message: `Report name "${name}" is too generic. Consider a descriptive name like "${suggested}".`,
          severity: 'warning',
          reportIndex,
        });
        return;
      }
    }
  }

  private suggestReportName(report: ReportDef): string {
    const object = report.dataSource.primaryObject.replace(/_/g, ' ');
    const vizMap: Record<string, string> = {
      table: 'Table', bar_chart: 'Bar Chart', line_chart: 'Trend',
      pie_chart: 'Breakdown', donut_chart: 'Breakdown', area_chart: 'Trend',
      number: 'KPI', funnel_chart: 'Funnel', pivot_table: 'Pivot',
    };
    const vizLabel = vizMap[report.visualization] || 'Report';

    const fieldLabels = report.fields
      .slice(0, 2)
      .map((f) => {
        if (f.label) return f.label;
        const agg = f.aggregation !== 'none' ? `${f.aggregation} of ` : '';
        return `${agg}${f.property.replace(/_/g, ' ')}`;
      });

    const groupSuffix = report.groupBy?.length
      ? ` by ${report.groupBy[0].replace(/_/g, ' ')}`
      : '';

    const capitalObject = object.charAt(0).toUpperCase() + object.slice(1);
    return `${capitalObject} ${vizLabel}: ${fieldLabels.join(', ')}${groupSuffix}`;
  }

  // ─── Cross-Object Join Validation ───────────────────────────────────────

  private validateJoinPaths(
    primary: CrmObject,
    joined: CrmObject[],
    reportIndex: number,
    errors: PreflightResult['errors'],
  ): void {
    const validTargets = VALID_JOIN_PATHS[primary];

    for (const target of joined) {
      if (target === primary) {
        errors.push({
          code: 'SELF_JOIN',
          message: `Cannot join "${primary}" to itself.`,
          fix: 'Remove the self-referencing join, or use filters instead.',
          reportIndex,
        });
        continue;
      }

      if (!validTargets || !validTargets.has(target)) {
        const available = validTargets ? [...validTargets].join(', ') : 'none';
        errors.push({
          code: 'INVALID_JOIN_PATH',
          message: `HubSpot does not support joining "${primary}" to "${target}". Valid join targets for ${primary}: ${available}.`,
          fix: `Change the joined object to one of: ${available}. Alternatively, create separate reports for each object and combine them on the dashboard.`,
          reportIndex,
        });
      }
    }
  }

  // ─── Date Range Validation ──────────────────────────────────────────────

  private validateDateRange(
    report: ReportDef,
    reportIndex: number,
    errors: PreflightResult['errors'],
    warnings: Warning[],
  ): void {
    if (report.dateRange !== 'custom') return;

    if (!report.customDateRange) {
      errors.push({
        code: 'CUSTOM_DATE_RANGE_MISSING',
        message: `Report "${report.name}" uses dateRange "custom" but no customDateRange was provided.`,
        fix: 'Add a customDateRange with start and end dates, or use a relative date range like "last_30_days".',
        reportIndex,
      });
      return;
    }

    const startDate = new Date(report.customDateRange.start);
    const endDate = new Date(report.customDateRange.end);

    if (isNaN(startDate.getTime())) {
      errors.push({
        code: 'INVALID_START_DATE',
        message: `Custom date range start "${report.customDateRange.start}" is not a valid date.`,
        fix: 'Use an ISO 8601 date string, e.g., "2024-01-01" or "2024-01-01T00:00:00Z".',
        reportIndex,
      });
      return;
    }

    if (isNaN(endDate.getTime())) {
      errors.push({
        code: 'INVALID_END_DATE',
        message: `Custom date range end "${report.customDateRange.end}" is not a valid date.`,
        fix: 'Use an ISO 8601 date string, e.g., "2024-12-31" or "2024-12-31T23:59:59Z".',
        reportIndex,
      });
      return;
    }

    if (startDate >= endDate) {
      errors.push({
        code: 'DATE_RANGE_INVERTED',
        message: `Custom date range start (${report.customDateRange.start}) must be before end (${report.customDateRange.end}).`,
        fix: 'Swap the start and end dates, or correct the date values.',
        reportIndex,
      });
      return;
    }

    const daySpan = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
    if (daySpan > LIMITS.MAX_DATE_RANGE_DAYS) {
      warnings.push({
        code: 'WIDE_DATE_RANGE',
        message: `Custom date range spans ${Math.round(daySpan)} days (>${LIMITS.MAX_DATE_RANGE_DAYS} days). This may cause slow query performance. Consider using a relative range like "last_365_days" for recurring dashboards.`,
        severity: 'warning',
        reportIndex,
      });
    }
  }

  // ─── Visualization-Data Compatibility ───────────────────────────────────

  private validateVisualizationCompatibility(
    report: ReportDef,
    reportIndex: number,
    primaryProps: Map<string, PropertyMeta> | undefined,
    warnings: Warning[],
  ): void {
    const viz = report.visualization;

    // Pie/donut chart with too many groups
    if ((viz === 'pie_chart' || viz === 'donut_chart') && report.groupBy?.length) {
      // If grouping by an enumeration with many options, warn
      const groupProp = report.groupBy[0];
      const propInfo = primaryProps?.get(groupProp);
      if (propInfo?.options && propInfo.options.length > LIMITS.MAX_PIE_CHART_GROUPS) {
        warnings.push({
          code: 'PIE_CHART_TOO_MANY_SLICES',
          message: `Pie/donut chart grouped by "${groupProp}" which has ${propInfo.options.length} options. Charts with >${LIMITS.MAX_PIE_CHART_GROUPS} slices are hard to read. Consider using a bar chart instead.`,
          severity: 'warning',
          reportIndex,
        });
      }
    }

    // Funnel chart should have sequential stage-like data
    if (viz === 'funnel_chart') {
      const hasEnumGroupBy = report.groupBy?.some((g) => {
        const propInfo = primaryProps?.get(g);
        return propInfo?.type === 'enumeration';
      });
      if (!hasEnumGroupBy) {
        warnings.push({
          code: 'FUNNEL_WITHOUT_STAGES',
          message: 'Funnel chart works best with a groupBy on a sequential enumeration property (e.g., deal stages, lifecycle stages). The current groupBy may not produce a meaningful funnel.',
          severity: 'warning',
          reportIndex,
        });
      }
    }

    // Number visualization with multiple fields
    if (viz === 'number' && report.fields.length > 1) {
      warnings.push({
        code: 'NUMBER_VIZ_MULTIPLE_FIELDS',
        message: `Number visualization is designed for a single KPI metric, but this report has ${report.fields.length} fields. Only the first field will be prominently displayed. Consider using separate "number" reports for each metric.`,
        severity: 'warning',
        reportIndex,
      });
    }

    // Line/area chart without time-based groupBy
    if ((viz === 'line_chart' || viz === 'area_chart') && report.groupBy?.length) {
      const hasTimeGroup = report.groupBy.some((g) => {
        const propInfo = primaryProps?.get(g);
        return propInfo && TIME_PROPERTY_TYPES.has(propInfo.type);
      });
      if (!hasTimeGroup) {
        warnings.push({
          code: 'LINE_CHART_NO_TIME_AXIS',
          message: 'Line/area charts work best with a time-based groupBy (e.g., createdate, closedate). Without a date axis, the chart may render as an awkward category plot. Consider using a bar chart instead.',
          severity: 'warning',
          reportIndex,
        });
      }
    } else if ((viz === 'line_chart' || viz === 'area_chart') && !report.groupBy?.length) {
      warnings.push({
        code: 'LINE_CHART_NO_GROUPBY',
        message: 'Line/area charts require a groupBy field to define the x-axis. Without groupBy, this chart will render as a single data point.',
        severity: 'warning',
        reportIndex,
      });
    }
  }

  // ─── Permission/Scope Checks ────────────────────────────────────────────

  private validateRequiredScopes(
    report: ReportDef,
    reportIndex: number,
    _ctx: SkillContext,
    warnings: Warning[],
  ): void {
    const allObjects = [
      report.dataSource.primaryObject,
      ...(report.dataSource.joinedObjects || []),
    ];

    const requiredScopes: string[] = [];
    for (const obj of allObjects) {
      const scopes = SCOPES_BY_OBJECT[obj];
      if (scopes) {
        requiredScopes.push(...scopes);
      }
    }

    if (requiredScopes.length > 0) {
      warnings.push({
        code: 'SCOPE_REMINDER',
        message: `Report "${report.name}" accesses ${allObjects.join(', ')}. Ensure your API token includes scopes: ${[...new Set(requiredScopes)].join(', ')}.`,
        severity: 'info',
        reportIndex,
      });
    }
  }

  // ─── Dashboard Layout Optimization ──────────────────────────────────────

  private computeDashboardLayout(
    reports: ReportDef[],
  ): z.infer<typeof DashboardLayoutSchema> {
    // Classify reports by visualization type
    const kpiIndices: number[] = [];
    const chartIndices: number[] = [];
    const tableIndices: number[] = [];

    for (let i = 0; i < reports.length; i++) {
      const viz = reports[i].visualization;
      if (viz === 'number') {
        kpiIndices.push(i);
      } else if (viz === 'table' || viz === 'pivot_table') {
        tableIndices.push(i);
      } else {
        chartIndices.push(i);
      }
    }

    const rows: Array<{ type: 'kpi_row' | 'chart_row' | 'table_row' | 'mixed_row'; reportIndices: number[]; columns: number }> = [];

    // KPIs go in the top row(s), up to 4 per row
    for (let i = 0; i < kpiIndices.length; i += 4) {
      const batch = kpiIndices.slice(i, i + 4);
      rows.push({
        type: 'kpi_row',
        reportIndices: batch,
        columns: Math.min(batch.length, 4),
      });
    }

    // Charts go in the middle, 2 per row
    for (let i = 0; i < chartIndices.length; i += 2) {
      const batch = chartIndices.slice(i, i + 2);
      rows.push({
        type: 'chart_row',
        reportIndices: batch,
        columns: Math.min(batch.length, 2),
      });
    }

    // Tables go at the bottom, full-width (1 per row)
    for (const idx of tableIndices) {
      rows.push({
        type: 'table_row',
        reportIndices: [idx],
        columns: 1,
      });
    }

    // If no classification produced rows (all same type), use a simple grid
    if (rows.length === 0) {
      for (let i = 0; i < reports.length; i += 2) {
        const batch = reports.slice(i, i + 2).map((_, j) => i + j);
        rows.push({
          type: 'mixed_row',
          reportIndices: batch,
          columns: batch.length,
        });
      }
    }

    const layoutDescription = [
      kpiIndices.length > 0 ? `${kpiIndices.length} KPI number(s) in top row(s)` : null,
      chartIndices.length > 0 ? `${chartIndices.length} chart(s) in middle rows (2-up)` : null,
      tableIndices.length > 0 ? `${tableIndices.length} table(s) in bottom rows (full-width)` : null,
    ].filter(Boolean).join(', ');

    return {
      rows,
      totalReports: reports.length,
      optimizedLayout: layoutDescription || 'Default 2-column grid',
    };
  }

  // ─── Report Body Builder ────────────────────────────────────────────────

  private buildReportBody(def: ReportDef): Record<string, unknown> {
    const body: Record<string, unknown> = {
      name: def.name,
      type: def.type,
      dataSource: {
        primaryObject: def.dataSource.primaryObject,
        ...(def.dataSource.joinedObjects?.length ? { joins: def.dataSource.joinedObjects } : {}),
      },
      columns: def.fields.map((f) => ({
        property: f.property,
        aggregation: f.aggregation !== 'none' ? f.aggregation : undefined,
        label: f.label,
      })),
      visualization: def.visualization,
      limit: def.limit,
      dateRange: def.dateRange,
    };

    if (def.customDateRange && def.dateRange === 'custom') {
      body.customDateRange = def.customDateRange;
    }

    if (def.filters?.length) {
      body.filters = def.filters.map((f) => ({
        property: f.property,
        operator: f.operator,
        value: f.value,
        values: f.values,
      }));
    }

    if (def.groupBy?.length) {
      body.groupBy = def.groupBy;
    }

    if (def.sortBy) {
      body.sort = { property: def.sortBy.property, direction: def.sortBy.direction };
    }

    return body;
  }

  // ─── Helpers ────────────────────────────────────────────────────────────

  /**
   * Counts the total number of discrete validation checks that ran during
   * pre-flight, for use in the validation report summary.
   */
  private countPreflightChecks(preflight: PreflightResult): number {
    // Base checks: property fetch per object type + per-report checks
    let count = preflight.propertyMeta.size; // property fetches

    for (const preview of preflight.reportPreviews) {
      count += 1; // name validation
      count += preview.joinedObjects.length; // join path checks
      count += preview.fieldMappings.length; // field existence + aggregation checks
      count += preview.groupByFields.length; // groupBy checks
      count += 1; // date range validation
      count += 1; // visualization compatibility
      count += 1; // scope check
    }

    if (preflight.dashboardLayout) {
      count += 1; // dashboard layout check
      count += 1; // report count check
    }

    return count;
  }

  // ─── Rich Error Context ─────────────────────────────────────────────────

  private enrichApiError(
    rawMessage: string,
    entityType: 'report' | 'dashboard',
    entityName: string,
  ): { code: string; message: string; retryable: boolean } {
    const lower = rawMessage.toLowerCase();

    if (lower.includes('429') || lower.includes('rate limit')) {
      return {
        code: 'RATE_LIMIT_EXCEEDED',
        message:
          `HubSpot API rate limit exceeded while creating ${entityType} "${entityName}". ` +
          'The request was throttled. This is usually transient.\n\n' +
          'Fix: Retry in 10-15 seconds. If this persists, reduce concurrent API calls.',
        retryable: true,
      };
    }

    if (lower.includes('401') || lower.includes('unauthorized')) {
      return {
        code: 'AUTHENTICATION_FAILED',
        message:
          'HubSpot API returned 401 Unauthorized. The access token may be expired or missing required scopes.\n\n' +
          'Fix: Regenerate your HubSpot private app token and ensure it includes "analytics.read" and "reports.write" scopes.',
        retryable: false,
      };
    }

    if (lower.includes('403') || lower.includes('forbidden')) {
      return {
        code: 'INSUFFICIENT_PERMISSIONS',
        message:
          `HubSpot API returned 403 Forbidden while creating ${entityType} "${entityName}". ` +
          'Your portal may not have access to the Reports API (requires Professional or Enterprise tier), ' +
          'or the private app token lacks the required scope.\n\n' +
          'Fix: Verify your HubSpot subscription includes Custom Reports, and that your token has "reports.write" scope.',
        retryable: false,
      };
    }

    if (lower.includes('422') || lower.includes('validation')) {
      return {
        code: 'HUBSPOT_VALIDATION_ERROR',
        message:
          `HubSpot rejected the ${entityType} definition for "${entityName}": ${rawMessage}\n\n` +
          'Fix: Review the field and filter configurations. Use dryRun mode to validate before creating.',
        retryable: false,
      };
    }

    if (lower.includes('500') || lower.includes('internal server')) {
      return {
        code: 'HUBSPOT_INTERNAL_ERROR',
        message:
          'HubSpot API returned a 500 Internal Server Error. This is a server-side issue.\n\n' +
          'Fix: Retry in a few minutes. If the issue persists, check https://status.hubspot.com.',
        retryable: true,
      };
    }

    return {
      code: 'HUBSPOT_API_ERROR',
      message:
        `HubSpot API error while creating ${entityType} "${entityName}": ${rawMessage}\n\n` +
        'Fix: Review the full error message above. Use dryRun mode to validate before creating.',
      retryable: lower.includes('429'),
    };
  }
}

export default new ReportDashboardBuilderSkill();
