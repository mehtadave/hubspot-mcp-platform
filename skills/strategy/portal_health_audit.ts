import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

// ─── Constants & Benchmarks ──────────────────────────────────────────────────

/** HubSpot platform limits by tier. */
const PORTAL_TIER_LIMITS: Record<string, {
  customProperties: number;
  workflows: number;
  lists: number;
  reportingDashboards: number;
  apiCallsPerDay: number;
  emailSendsPerMonth: number;
}> = {
  free:       { customProperties: 10,   workflows: 0,     lists: 5,      reportingDashboards: 3,  apiCallsPerDay: 100,    emailSendsPerMonth: 2000 },
  starter:    { customProperties: 1000,  workflows: 0,     lists: 25,     reportingDashboards: 10, apiCallsPerDay: 250000, emailSendsPerMonth: 5000 },
  professional: { customProperties: 1000, workflows: 300,  lists: 1000,   reportingDashboards: 25, apiCallsPerDay: 500000, emailSendsPerMonth: 50000 },
  enterprise: { customProperties: 1000,  workflows: 1000,  lists: 1500,   reportingDashboards: 50, apiCallsPerDay: 500000, emailSendsPerMonth: 100000 },
};

/** Industry-average benchmarks for comparison. */
const BENCHMARKS = {
  sales: {
    winRate: 25,                 // % — typical B2B SaaS
    avgCycleDays: 60,            // days — mid-market
    pipelineCoverageRatio: 3.0,  // 3x pipeline coverage vs quota
    staleThresholdDays: 30,
    dealRotThresholdDays: 60,
  },
  marketing: {
    emailBounceRate: 2.0,        // % hard + soft
    emailSpamRate: 0.1,          // %
    emailUnsubscribeRate: 0.5,   // %
    emailOpenRate: 20,           // %
    emailClickRate: 2.5,         // %
    formConversionRate: 3,       // %
    landingPageConversionRate: 5, // %
  },
  funnel: {
    leadToMql: 15,               // %
    mqlToSql: 25,                // %
    sqlToOpportunity: 50,        // %
    opportunityToCustomer: 25,   // %
  },
  dataQuality: {
    completenessTarget: 80,      // % filled weighted fields
    staleContactDays: 180,
    duplicateRateAcceptable: 5,  // %
    propertyUtilizationMin: 20,  // % — below this, property is likely unused
  },
  automation: {
    workflowErrorRateMax: 5,     // %
    enrollmentCompletionMin: 60, // %
  },
};

/** Weights for the overall health score composite. */
const DIMENSION_WEIGHTS: Record<string, number> = {
  crmHealth: 15,
  dataQuality: 20,
  salesPerformance: 15,
  marketingHealth: 10,
  automationAudit: 10,
  integrationHealth: 5,
  securityCompliance: 10,
  scoringLifecycle: 10,
  contentCms: 5,
};

/** Required API scopes per audit dimension. */
const SCOPE_REQUIREMENTS: Record<string, string[]> = {
  crmHealth:            ['crm.objects.contacts.read', 'crm.objects.companies.read', 'crm.objects.deals.read', 'crm.schemas.read'],
  dataQuality:          ['crm.objects.contacts.read', 'crm.objects.companies.read', 'crm.objects.deals.read'],
  salesPerformance:     ['crm.objects.deals.read', 'crm.objects.owners.read'],
  marketingHealth:      ['content.read'],
  automationAudit:      ['automation.read'],
  integrationHealth:    ['integrations.read'],
  securityCompliance:   ['crm.objects.owners.read'],
  scoringLifecycle:     ['crm.objects.contacts.read'],
  contentCms:           ['content.read'],
};

/** Estimated API calls per dimension (for dry-run planning). */
const ESTIMATED_API_CALLS: Record<string, number> = {
  crmHealth: 15,
  dataQuality: 12,
  salesPerformance: 20,
  marketingHealth: 8,
  automationAudit: 6,
  integrationHealth: 4,
  securityCompliance: 5,
  scoringLifecycle: 10,
  contentCms: 6,
};

/** Field importance weights for completeness scoring (higher = more critical). */
const FIELD_WEIGHTS: Record<string, Record<string, number>> = {
  contacts:  { email: 10, firstname: 7, lastname: 7, phone: 5, company: 4, hubspot_owner_id: 3, lifecyclestage: 6 },
  companies: { domain: 10, name: 8, phone: 4, industry: 3, hubspot_owner_id: 3, city: 2, country: 2 },
  deals:     { dealname: 9, amount: 7, dealstage: 8, pipeline: 5, hubspot_owner_id: 3, closedate: 6 },
};

/** Naming convention patterns for property names (camelCase, snake_case, etc.). */
const NAMING_PATTERNS: Record<string, RegExp> = {
  camelCase:  /^[a-z][a-zA-Z0-9]*$/,
  snake_case: /^[a-z][a-z0-9_]*$/,
  PascalCase: /^[A-Z][a-zA-Z0-9]*$/,
  kebab_case: /^[a-z][a-z0-9-]*$/,
  mixed:      /./,
};

// ─── Input Schema ────────────────────────────────────────────────────────────

const AuditDimension = z.enum([
  'crm_health',
  'data_quality',
  'sales_performance',
  'marketing_health',
  'automation_audit',
  'integration_health',
  'security_compliance',
  'scoring_lifecycle',
  'content_cms',
]);

const Input = z.object({
  dryRun: z.boolean().default(false)
    .describe('When true, returns estimated API calls, data availability, and scope checks without executing the audit'),
  portalTier: z.enum(['free', 'starter', 'professional', 'enterprise']).default('professional')
    .describe('HubSpot portal tier — affects available APIs and feature set'),
  dimensions: z.array(AuditDimension).default([
    'crm_health', 'data_quality', 'sales_performance', 'marketing_health',
    'automation_audit', 'integration_health', 'security_compliance',
    'scoring_lifecycle', 'content_cms',
  ]).describe('Audit dimensions to include'),
  lookbackMonths: z.number().int().min(1).max(36).default(12)
    .describe('How many months of historical data to analyze'),
  sampleSize: z.number().int().min(50).max(5000).default(500)
    .describe('Max records to sample per object type for detailed analysis'),
  includeRemediation: z.boolean().default(true)
    .describe('Generate prioritized remediation roadmap'),
  compareToLastPeriod: z.boolean().default(true)
    .describe('Include period-over-period comparison'),
});
type In = z.infer<typeof Input>;

// ─── Output Sub-Schemas ──────────────────────────────────────────────────────

const PreflightResult = z.object({
  scopeChecks: z.array(z.object({
    dimension: z.string(),
    requiredScopes: z.array(z.string()),
    available: z.boolean(),
    missingScopes: z.array(z.string()),
  })),
  tierLimitations: z.array(z.string()),
  estimatedApiCalls: z.number(),
  estimatedDurationSeconds: z.number(),
  dataAvailability: z.array(z.object({
    dimension: z.string(),
    available: z.boolean(),
    reason: z.string().nullable(),
  })),
});

const PropertyAnalysis = z.object({
  objectType: z.string(),
  totalProperties: z.number(),
  hubspotDefined: z.number(),
  custom: z.number(),
  utilizationRate: z.number().describe('% of records with this property populated, averaged across custom props'),
  unusedProperties: z.array(z.object({
    name: z.string(),
    label: z.string(),
    type: z.string(),
    populatedPercent: z.number(),
    lastModified: z.string().nullable(),
  })),
  namingConventionBreakdown: z.record(z.string(), z.number()),
  dominantConvention: z.string(),
  inconsistentNames: z.array(z.string()),
});

const CrmHealthDimension = z.object({
  score: z.number().describe('0-100 CRM health score'),
  propertyAnalysis: z.array(PropertyAnalysis),
  customPropertySprawl: z.object({
    totalCustom: z.number(),
    unusedCount: z.number(),
    sprawlRisk: z.enum(['low', 'medium', 'high', 'critical']),
    recommendation: z.string(),
  }),
  schemaOptimizations: z.array(z.object({
    objectType: z.string(),
    suggestion: z.string(),
    impact: z.enum(['low', 'medium', 'high']),
  })),
});

const DataQualityDimension = z.object({
  score: z.number().describe('0-100 data quality score'),
  completeness: z.object({
    overall: z.number().describe('Weighted completeness % across all object types'),
    byObjectType: z.array(z.object({
      objectType: z.string(),
      completenessPercent: z.number(),
      fieldBreakdown: z.array(z.object({
        field: z.string(),
        populatedPercent: z.number(),
        weight: z.number(),
        weightedScore: z.number(),
      })),
    })),
  }),
  consistency: z.object({
    emailFormatIssues: z.number(),
    phoneFormatIssues: z.number(),
    addressInconsistencies: z.number(),
    sampleIssues: z.array(z.object({
      recordId: z.string(),
      field: z.string(),
      currentValue: z.string(),
      issue: z.string(),
      suggestedFix: z.string().nullable(),
    })),
  }),
  freshness: z.object({
    staleRecords: z.object({
      last30Days: z.number(),
      last90Days: z.number(),
      last180Days: z.number(),
      last365Days: z.number(),
      older: z.number(),
    }),
    avgDaysSinceUpdate: z.number(),
    stalestObjectType: z.string(),
  }),
  duplicateEstimate: z.object({
    estimatedRate: z.number(),
    estimatedCount: z.number(),
    methodology: z.string(),
  }),
  invalidData: z.object({
    malformedEmails: z.number(),
    impossibleDates: z.number(),
    suspiciousPatterns: z.number(),
    sampleInvalid: z.array(z.object({
      recordId: z.string(),
      field: z.string(),
      value: z.string(),
      reason: z.string(),
    })),
  }),
});

const SalesPerformanceDimension = z.object({
  score: z.number().describe('0-100 sales health score'),
  pipeline: z.object({
    totalPipelines: z.number(),
    stages: z.array(z.object({
      pipelineId: z.string(),
      pipelineName: z.string(),
      stageName: z.string(),
      stageId: z.string(),
      dealCount: z.number(),
      totalValue: z.number(),
      avgAgeInDays: z.number(),
      benchmarkDistribution: z.number().nullable().describe('Expected % of deals in this stage'),
    })),
    stageSkipDetection: z.array(z.object({
      dealId: z.string(),
      dealName: z.string(),
      skippedFrom: z.string(),
      skippedTo: z.string(),
    })),
    dealRot: z.object({
      count: z.number(),
      totalValue: z.number(),
      avgDaysStale: z.number(),
      threshold: z.number(),
    }),
  }),
  winLoss: z.object({
    winRate: z.number(),
    winRateBenchmark: z.number(),
    totalWon: z.number(),
    totalLost: z.number(),
    totalOpen: z.number(),
    totalRevenue: z.number(),
    avgDealSize: z.number(),
    avgSalesCycleDays: z.number(),
  }),
  repDistribution: z.object({
    totalReps: z.number(),
    medianRevenue: z.number(),
    meanRevenue: z.number(),
    stdDevRevenue: z.number(),
    topQuartileThreshold: z.number(),
    bottomQuartileThreshold: z.number(),
    giniCoefficient: z.number().describe('0-1 inequality measure — 0 = perfectly equal, 1 = one rep has all revenue'),
    distributionNote: z.string(),
  }),
  periodComparison: z.object({
    revenueChange: z.number(),
    dealCountChange: z.number(),
    winRateChange: z.number(),
    cycleDaysChange: z.number(),
  }).nullable(),
});

const MarketingHealthDimension = z.object({
  score: z.number().describe('0-100 marketing health score'),
  emailDeliverability: z.object({
    bounceRate: z.number(),
    bounceRateBenchmark: z.number(),
    spamRate: z.number(),
    unsubscribeRate: z.number(),
    unsubscribeTrend: z.enum(['improving', 'stable', 'worsening', 'unknown']),
    openRate: z.number(),
    clickRate: z.number(),
    healthVerdict: z.string(),
  }),
  listHygiene: z.object({
    totalLists: z.number(),
    activeLists: z.number(),
    staleLists: z.number().describe('Lists not used in campaigns or workflows in 90+ days'),
    oversizedLists: z.number().describe('Lists exceeding recommended size'),
    emptyLists: z.number(),
    recommendations: z.array(z.string()),
  }),
  formPerformance: z.object({
    totalForms: z.number(),
    avgConversionRate: z.number(),
    conversionBenchmark: z.number(),
    topForms: z.array(z.object({ name: z.string(), submissions: z.number(), conversionRate: z.number() })),
    underperformingForms: z.array(z.object({ name: z.string(), views: z.number(), submissions: z.number(), conversionRate: z.number() })),
  }),
  workflowEfficiency: z.object({
    totalEnrolled: z.number(),
    totalCompleted: z.number(),
    completionRate: z.number(),
    errorCount: z.number(),
    errorRate: z.number(),
  }),
});

const AutomationAuditDimension = z.object({
  score: z.number().describe('0-100 automation health score'),
  overview: z.object({
    totalWorkflows: z.number(),
    activeWorkflows: z.number(),
    inactiveWorkflows: z.number(),
    activeRate: z.number(),
  }),
  errorProne: z.array(z.object({
    workflowId: z.string(),
    workflowName: z.string(),
    errorCount: z.number(),
    errorRate: z.number(),
    lastError: z.string().nullable(),
  })),
  enrollmentAnomalies: z.array(z.object({
    workflowId: z.string(),
    workflowName: z.string(),
    enrollmentCount: z.number(),
    anomalyType: z.string(),
    detail: z.string(),
  })),
  suppressionListHealth: z.object({
    totalSuppressed: z.number(),
    suppressionGrowthRate: z.number().nullable(),
    recommendation: z.string().nullable(),
  }),
});

const IntegrationHealthDimension = z.object({
  score: z.number().describe('0-100 integration health score'),
  connectedIntegrations: z.array(z.object({
    name: z.string(),
    status: z.enum(['active', 'inactive', 'error', 'unknown']),
    lastSyncTime: z.string().nullable(),
    syncErrorRate: z.number().nullable(),
  })),
  apiUsage: z.object({
    dailyCallsUsed: z.number().nullable(),
    dailyCallLimit: z.number(),
    utilizationPercent: z.number().nullable(),
    riskLevel: z.enum(['low', 'medium', 'high', 'critical']),
  }),
  dataFlowIssues: z.array(z.string()),
});

const SecurityComplianceDimension = z.object({
  score: z.number().describe('0-100 security/compliance score'),
  userAudit: z.object({
    totalUsers: z.number(),
    activeUsers: z.number(),
    inactiveUsers: z.number(),
    inactiveThresholdDays: z.number(),
    superAdminCount: z.number(),
    overPermissionedRisk: z.enum(['low', 'medium', 'high']),
    recommendations: z.array(z.string()),
  }),
  gdprIndicators: z.object({
    hasPrivacyPolicy: z.boolean().nullable(),
    hasCookieConsent: z.boolean().nullable(),
    hasDoubleOptIn: z.boolean().nullable(),
    dataRetentionConcerns: z.array(z.string()),
    complianceVerdict: z.string(),
  }),
});

const ScoringLifecycleDimension = z.object({
  score: z.number().describe('0-100 scoring/lifecycle score'),
  lifecycleDistribution: z.array(z.object({
    stage: z.string(),
    count: z.number(),
    percentage: z.number(),
  })),
  stageVelocity: z.array(z.object({
    fromStage: z.string(),
    toStage: z.string(),
    avgDays: z.number(),
    medianDays: z.number(),
  })),
  mqlToSqlConversion: z.object({
    rate: z.number(),
    benchmark: z.number(),
    gap: z.number(),
    trend: z.enum(['improving', 'stable', 'declining', 'unknown']),
  }),
  biggestFunnelLeak: z.object({
    fromStage: z.string(),
    toStage: z.string(),
    dropoffRate: z.number(),
  }).nullable(),
});

const ContentCmsDimension = z.object({
  score: z.number().describe('0-100 content/CMS score'),
  blogPerformance: z.object({
    totalPosts: z.number(),
    postsInPeriod: z.number(),
    avgViews: z.number().nullable(),
    publishingFrequency: z.string(),
  }).nullable(),
  pagePerformance: z.object({
    totalPages: z.number(),
    avgPageViews: z.number().nullable(),
    topPages: z.array(z.object({ title: z.string(), views: z.number() })),
  }).nullable(),
  seoIndicators: z.object({
    pagesWithoutMetaDescription: z.number().nullable(),
    pagesWithoutTitle: z.number().nullable(),
    duplicateTitles: z.number().nullable(),
    verdict: z.string(),
  }),
});

const RemediationItem = z.object({
  dimension: z.string(),
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  category: z.enum(['quick_win', 'strategic', 'maintenance', 'investigation']),
  finding: z.string(),
  recommendation: z.string(),
  estimatedImpact: z.string(),
  estimatedEffort: z.enum(['minutes', 'hours', 'days', 'weeks']),
  priority: z.number().describe('1 = highest priority'),
});

const DimensionScorecard = z.object({
  dimension: z.string(),
  score: z.number(),
  grade: z.enum(['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D', 'F']),
  summary: z.string(),
  topIssues: z.array(z.string()),
});

const Output = z.object({
  // ─── Metadata ─────────────────────────────────────────────────────
  auditId: z.string(),
  generatedAt: z.string(),
  portalTier: z.string(),
  periodAnalyzed: z.object({ start: z.string(), end: z.string() }),
  dryRun: z.boolean(),

  // ─── Pre-flight (always populated) ────────────────────────────────
  preflight: PreflightResult,

  // ─── Dimension Results (populated when not dryRun) ────────────────
  crmHealth: CrmHealthDimension.nullable(),
  dataQuality: DataQualityDimension.nullable(),
  salesPerformance: SalesPerformanceDimension.nullable(),
  marketingHealth: MarketingHealthDimension.nullable(),
  automationAudit: AutomationAuditDimension.nullable(),
  integrationHealth: IntegrationHealthDimension.nullable(),
  securityCompliance: SecurityComplianceDimension.nullable(),
  scoringLifecycle: ScoringLifecycleDimension.nullable(),
  contentCms: ContentCmsDimension.nullable(),

  // ─── Overall Health Score ─────────────────────────────────────────
  overallHealthScore: z.object({
    score: z.number().describe('Weighted composite 0-100'),
    grade: z.string(),
    dimensionScores: z.array(DimensionScorecard),
  }).nullable(),

  // ─── Executive Summary & Remediation ──────────────────────────────
  executiveSummary: z.string().nullable(),
  remediationRoadmap: z.array(RemediationItem).nullable(),
});
type Out = z.infer<typeof Output>;

// ─── Internal Types ──────────────────────────────────────────────────────────

interface CrmRecord {
  id: string;
  properties: Record<string, string | null>;
  createdAt: string;
}

interface PropertyInfo {
  name: string;
  label: string;
  type: string;
  hubspotDefined: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** Enriched API error with HubSpot-specific context. */
interface EnrichedApiError {
  endpoint: string;
  statusCode: number | null;
  message: string;
  correlationId: string | null;
  retryable: boolean;
  context: string;
}

// ─── Skill Implementation ────────────────────────────────────────────────────

class PortalHealthAuditSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'portal_health_audit',
    description:
      'Comprehensive, production-grade HubSpot portal audit modeled after a senior consultant ' +
      'engagement. Evaluates 9 dimensions: CRM health (property utilization, sprawl, naming ' +
      'conventions), data quality (completeness, consistency, freshness, duplicates, invalid data), ' +
      'sales performance (pipeline distribution, stage skips, deal rot, rep distribution), marketing ' +
      'health (deliverability, list hygiene, form conversion, workflow efficiency), automation audit ' +
      '(error-prone workflows, enrollment anomalies, suppression health), integration health (sync ' +
      'errors, API usage), security & compliance (inactive users, GDPR indicators), scoring & ' +
      'lifecycle (stage velocity, MQL-to-SQL conversion, funnel leaks), and content/CMS (blog ' +
      'performance, SEO indicators). Produces a weighted composite health score (0-100) with letter ' +
      'grade, dimension-by-dimension scorecards, executive summary, and prioritized remediation ' +
      'roadmap with quick wins vs strategic improvements. Supports dryRun mode to preview scope ' +
      'requirements and estimated API usage. Read-only — never modifies portal data.',
    hub: 'strategy',
    requiredScopes: [
      'crm.objects.contacts.read', 'crm.objects.companies.read',
      'crm.objects.deals.read', 'crm.objects.owners.read',
      'crm.schemas.read',
    ],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let reqs = 0;
    const auditId = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date();
    const periodStart = new Date(now);
    periodStart.setMonth(periodStart.getMonth() - input.lookbackMonths);
    const prevPeriodStart = new Date(periodStart);
    prevPeriodStart.setMonth(prevPeriodStart.getMonth() - input.lookbackMonths);

    // Normalize dimension names for internal use (crm_health -> crmHealth)
    const activeDimensions = input.dimensions.map((d) => d.replace(/_([a-z])/g, (_, c) => c.toUpperCase()));

    // ── Pre-flight validation ───────────────────────────────────────────
    const preflight = this.runPreflight(input, activeDimensions);

    const result: Partial<Out> = {
      auditId,
      generatedAt: now.toISOString(),
      portalTier: input.portalTier,
      periodAnalyzed: { start: periodStart.toISOString(), end: now.toISOString() },
      dryRun: input.dryRun,
      preflight,
      crmHealth: null,
      dataQuality: null,
      salesPerformance: null,
      marketingHealth: null,
      automationAudit: null,
      integrationHealth: null,
      securityCompliance: null,
      scoringLifecycle: null,
      contentCms: null,
      overallHealthScore: null,
      executiveSummary: null,
      remediationRoadmap: null,
    };

    // In dryRun mode, return the preflight without making any API calls
    if (input.dryRun) {
      await ctx.auditLogger.log({
        user: ctx.user, action: 'portal_health_audit', target: `audit:${auditId}`,
        input: { dryRun: true, dimensions: input.dimensions },
        result: 'dry_run',
      });
      return this.success(result as Out, start, reqs);
    }

    try {
      // ── CRM Health ──────────────────────────────────────────────────────
      if (activeDimensions.includes('crmHealth')) {
        try {
          const crmResult = await this.auditCrmHealth(ctx, input, () => reqs++);
          reqs += crmResult.apiCalls;
          result.crmHealth = crmResult.data;
        } catch (error) {
          result.crmHealth = this.buildDimensionError('crmHealth', error);
        }
      }

      // ── Data Quality ────────────────────────────────────────────────────
      if (activeDimensions.includes('dataQuality')) {
        try {
          const dqResult = await this.auditDataQuality(ctx, input, periodStart, () => reqs++);
          reqs += dqResult.apiCalls;
          result.dataQuality = dqResult.data;
        } catch (error) {
          result.dataQuality = this.buildDimensionError('dataQuality', error);
        }
      }

      // ── Sales Performance ───────────────────────────────────────────────
      if (activeDimensions.includes('salesPerformance')) {
        try {
          const salesResult = await this.auditSalesPerformance(
            ctx, input, periodStart, prevPeriodStart, () => reqs++,
          );
          reqs += salesResult.apiCalls;
          result.salesPerformance = salesResult.data;
        } catch (error) {
          result.salesPerformance = this.buildDimensionError('salesPerformance', error);
        }
      }

      // ── Marketing Health ────────────────────────────────────────────────
      if (activeDimensions.includes('marketingHealth')) {
        try {
          const marketResult = await this.auditMarketingHealth(ctx, input, periodStart, () => reqs++);
          reqs += marketResult.apiCalls;
          result.marketingHealth = marketResult.data;
        } catch (error) {
          result.marketingHealth = this.buildDimensionError('marketingHealth', error);
        }
      }

      // ── Automation Audit ────────────────────────────────────────────────
      if (activeDimensions.includes('automationAudit')) {
        try {
          const autoResult = await this.auditAutomation(ctx, input, () => reqs++);
          reqs += autoResult.apiCalls;
          result.automationAudit = autoResult.data;
        } catch (error) {
          result.automationAudit = this.buildDimensionError('automationAudit', error);
        }
      }

      // ── Integration Health ──────────────────────────────────────────────
      if (activeDimensions.includes('integrationHealth')) {
        try {
          const intResult = await this.auditIntegrations(ctx, input, () => reqs++);
          reqs += intResult.apiCalls;
          result.integrationHealth = intResult.data;
        } catch (error) {
          result.integrationHealth = this.buildDimensionError('integrationHealth', error);
        }
      }

      // ── Security & Compliance ───────────────────────────────────────────
      if (activeDimensions.includes('securityCompliance')) {
        try {
          const secResult = await this.auditSecurityCompliance(ctx, input, () => reqs++);
          reqs += secResult.apiCalls;
          result.securityCompliance = secResult.data;
        } catch (error) {
          result.securityCompliance = this.buildDimensionError('securityCompliance', error);
        }
      }

      // ── Scoring & Lifecycle ─────────────────────────────────────────────
      if (activeDimensions.includes('scoringLifecycle')) {
        try {
          const lcResult = await this.auditScoringLifecycle(ctx, input, periodStart, () => reqs++);
          reqs += lcResult.apiCalls;
          result.scoringLifecycle = lcResult.data;
        } catch (error) {
          result.scoringLifecycle = this.buildDimensionError('scoringLifecycle', error);
        }
      }

      // ── Content & CMS ──────────────────────────────────────────────────
      if (activeDimensions.includes('contentCms')) {
        try {
          const cmsResult = await this.auditContentCms(ctx, input, periodStart, () => reqs++);
          reqs += cmsResult.apiCalls;
          result.contentCms = cmsResult.data;
        } catch (error) {
          result.contentCms = this.buildDimensionError('contentCms', error);
        }
      }

      // ── Compute Overall Health Score ────────────────────────────────────
      result.overallHealthScore = this.computeOverallScore(result, activeDimensions);

      // ── Executive Summary ───────────────────────────────────────────────
      result.executiveSummary = this.generateExecutiveSummary(result);

      // ── Remediation Roadmap ─────────────────────────────────────────────
      if (input.includeRemediation) {
        result.remediationRoadmap = this.generateRemediationRoadmap(result, activeDimensions);
      }

      await ctx.auditLogger.log({
        user: ctx.user, action: 'portal_health_audit', target: `audit:${auditId}`,
        input: { dimensions: input.dimensions, lookbackMonths: input.lookbackMonths },
        result: 'success',
      });

      return this.success(result as Out, start, reqs);
    } catch (error) {
      const enriched = this.enrichApiError(error, 'portal_health_audit');
      return this.fail(
        'PORTAL_AUDIT_ERROR',
        `Audit failed: ${enriched.message} [endpoint=${enriched.endpoint}, correlationId=${enriched.correlationId || 'none'}]`,
        enriched.retryable,
        start,
        reqs,
      );
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // PRE-FLIGHT VALIDATION
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private runPreflight(
    input: In,
    activeDimensions: string[],
  ): z.infer<typeof PreflightResult> {
    const tierLimits = PORTAL_TIER_LIMITS[input.portalTier];
    const tierLimitations: string[] = [];

    if (input.portalTier === 'free') {
      tierLimitations.push('Free tier: workflows, sequences, and advanced reporting are not available');
      tierLimitations.push('Free tier: list limit of 5 — list hygiene analysis will be limited');
      tierLimitations.push('Free tier: API rate limit of 100 calls/day — audit may hit limits');
    }
    if (input.portalTier === 'starter') {
      tierLimitations.push('Starter tier: workflows are not available — automation audit will be skipped');
      tierLimitations.push('Starter tier: advanced reporting dashboards limited to 10');
    }
    if (input.portalTier === 'free' || input.portalTier === 'starter') {
      tierLimitations.push(`${input.portalTier} tier: Custom objects are not available`);
    }

    const scopeChecks = activeDimensions.map((dim) => {
      const required = SCOPE_REQUIREMENTS[dim] || [];
      return {
        dimension: dim,
        requiredScopes: required,
        available: true, // We assume scopes are available; the actual check happens on API call
        missingScopes: [] as string[],
      };
    });

    const estimatedApiCalls = activeDimensions.reduce(
      (sum, dim) => sum + (ESTIMATED_API_CALLS[dim] || 5), 0,
    );

    const dataAvailability = activeDimensions.map((dim) => {
      const isAvailable = this.isDimensionAvailable(dim, input.portalTier);
      return {
        dimension: dim,
        available: isAvailable.available,
        reason: isAvailable.reason,
      };
    });

    return {
      scopeChecks,
      tierLimitations,
      estimatedApiCalls,
      estimatedDurationSeconds: Math.ceil(estimatedApiCalls * 0.5), // ~500ms per API call avg
      dataAvailability,
    };
  }

  private isDimensionAvailable(dim: string, tier: string): { available: boolean; reason: string | null } {
    if (dim === 'automationAudit' && (tier === 'free' || tier === 'starter')) {
      return { available: false, reason: `Workflows require Professional or Enterprise tier (current: ${tier})` };
    }
    if (dim === 'contentCms' && tier === 'free') {
      return { available: false, reason: 'CMS features require at least Starter tier' };
    }
    if (dim === 'marketingHealth' && tier === 'free') {
      return { available: false, reason: 'Marketing email analytics require at least Starter tier' };
    }
    return { available: true, reason: null };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: CRM HEALTH
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditCrmHealth(
    ctx: SkillContext, input: In, _incr: () => void,
  ): Promise<{ data: z.infer<typeof CrmHealthDimension>; apiCalls: number }> {
    let apiCalls = 0;
    const objectTypes = ['contacts', 'companies', 'deals'] as const;
    const propertyAnalyses: z.infer<typeof PropertyAnalysis>[] = [];
    let totalCustom = 0;
    let totalUnused = 0;
    const schemaOptimizations: Array<{ objectType: string; suggestion: string; impact: 'low' | 'medium' | 'high' }> = [];

    for (const objType of objectTypes) {
      apiCalls++;
      let allProps: PropertyInfo[] = [];
      try {
        const propsResp = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.properties.coreApi.getAll(objType),
        );
        allProps = (propsResp.results || []).map((p) => ({
          name: p.name,
          label: p.label,
          type: p.type,
          hubspotDefined: !!p.hubspotDefined,
          createdAt: (p as any).createdAt || null,
          updatedAt: (p as any).updatedAt || null,
        }));
      } catch { /* graceful degradation — skip this object type */ }

      const hubspotDefined = allProps.filter((p) => p.hubspotDefined).length;
      const custom = allProps.filter((p) => !p.hubspotDefined);
      totalCustom += custom.length;

      // Sample records to measure property utilization
      apiCalls++;
      let sampleRecords: CrmRecord[] = [];
      try {
        const sampleFields = custom.slice(0, 50).map((p) => p.name); // API limit on requested props
        const resp = await ctx.rateLimiter.add(() =>
          (ctx.hubspotClient.crm as any)[objType].basicApi.getPage(
            Math.min(input.sampleSize, 100), undefined,
            sampleFields.length > 0 ? sampleFields : ['createdate'],
          ),
        );
        sampleRecords = (resp.results || []).map((r: any) => ({
          id: r.id, properties: r.properties, createdAt: r.createdAt || '',
        }));
      } catch { /* continue with empty sample */ }

      // Calculate utilization per custom property
      const unusedProps: z.infer<typeof PropertyAnalysis>['unusedProperties'] = [];
      let totalUtilization = 0;
      let propCount = 0;

      for (const prop of custom) {
        const populated = sampleRecords.filter(
          (r) => r.properties[prop.name] != null && r.properties[prop.name] !== '',
        ).length;
        const rate = sampleRecords.length > 0 ? Math.round((populated / sampleRecords.length) * 100) : 0;
        totalUtilization += rate;
        propCount++;

        if (rate < BENCHMARKS.dataQuality.propertyUtilizationMin) {
          unusedProps.push({
            name: prop.name,
            label: prop.label,
            type: prop.type,
            populatedPercent: rate,
            lastModified: prop.updatedAt || null,
          });
          totalUnused++;
        }
      }

      // Naming convention analysis
      const conventionCounts: Record<string, number> = {};
      const inconsistentNames: string[] = [];
      let dominantConvention = 'unknown';
      let maxConventionCount = 0;

      for (const prop of custom) {
        let matched = false;
        for (const [conventionName, pattern] of Object.entries(NAMING_PATTERNS)) {
          if (conventionName === 'mixed') continue;
          if (pattern.test(prop.name)) {
            conventionCounts[conventionName] = (conventionCounts[conventionName] || 0) + 1;
            if (conventionCounts[conventionName] > maxConventionCount) {
              maxConventionCount = conventionCounts[conventionName];
              dominantConvention = conventionName;
            }
            matched = true;
            break;
          }
        }
        if (!matched) {
          conventionCounts['mixed'] = (conventionCounts['mixed'] || 0) + 1;
          inconsistentNames.push(prop.name);
        }
      }

      // Flag names that don't match the dominant convention
      if (dominantConvention !== 'unknown') {
        const dominantPattern = NAMING_PATTERNS[dominantConvention];
        for (const prop of custom) {
          if (!dominantPattern.test(prop.name) && !inconsistentNames.includes(prop.name)) {
            inconsistentNames.push(prop.name);
          }
        }
      }

      propertyAnalyses.push({
        objectType: objType,
        totalProperties: allProps.length,
        hubspotDefined,
        custom: custom.length,
        utilizationRate: propCount > 0 ? Math.round(totalUtilization / propCount) : 100,
        unusedProperties: unusedProps.slice(0, 25), // Cap output size
        namingConventionBreakdown: conventionCounts,
        dominantConvention,
        inconsistentNames: inconsistentNames.slice(0, 20),
      });

      // Schema optimization suggestions
      if (unusedProps.length > 10) {
        schemaOptimizations.push({
          objectType: objType,
          suggestion: `${unusedProps.length} custom properties have <${BENCHMARKS.dataQuality.propertyUtilizationMin}% utilization — consider archiving unused properties to reduce clutter`,
          impact: 'medium',
        });
      }
      if (custom.length > 200) {
        schemaOptimizations.push({
          objectType: objType,
          suggestion: `${custom.length} custom properties is excessive — audit and consolidate to reduce schema complexity`,
          impact: 'high',
        });
      }
      if (inconsistentNames.length > 5) {
        schemaOptimizations.push({
          objectType: objType,
          suggestion: `${inconsistentNames.length} property names don't follow the dominant ${dominantConvention} convention — standardize naming for maintainability`,
          impact: 'low',
        });
      }
    }

    // Property sprawl assessment
    const sprawlRisk = totalCustom > 500 ? 'critical' as const
      : totalCustom > 200 ? 'high' as const
      : totalCustom > 100 ? 'medium' as const
      : 'low' as const;

    const sprawlRecommendation = sprawlRisk === 'low'
      ? 'Custom property count is healthy. Continue monitoring.'
      : sprawlRisk === 'medium'
        ? `${totalCustom} custom properties across all objects. Review and archive unused properties quarterly.`
        : `${totalCustom} custom properties is approaching sprawl territory. Conduct a property audit and establish a governance policy.`;

    // Compute dimension score
    const avgUtilization = propertyAnalyses.length > 0
      ? propertyAnalyses.reduce((s, p) => s + p.utilizationRate, 0) / propertyAnalyses.length : 100;
    const unusedPenalty = Math.min(30, totalUnused * 0.5);
    const sprawlPenalty = sprawlRisk === 'critical' ? 25 : sprawlRisk === 'high' ? 15 : sprawlRisk === 'medium' ? 8 : 0;
    const crmScore = Math.max(0, Math.min(100, Math.round(
      avgUtilization * 0.6 + (100 - unusedPenalty - sprawlPenalty) * 0.4,
    )));

    return {
      data: {
        score: crmScore,
        propertyAnalysis: propertyAnalyses,
        customPropertySprawl: {
          totalCustom,
          unusedCount: totalUnused,
          sprawlRisk,
          recommendation: sprawlRecommendation,
        },
        schemaOptimizations,
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: DATA QUALITY
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditDataQuality(
    ctx: SkillContext, input: In, periodStart: Date, _incr: () => void,
  ): Promise<{ data: z.infer<typeof DataQualityDimension>; apiCalls: number }> {
    let apiCalls = 0;
    const objectTypes = ['contacts', 'companies', 'deals'] as const;

    // ── Completeness Analysis ────────────────────────────────────────────
    const completenessResults: z.infer<typeof DataQualityDimension>['completeness']['byObjectType'] = [];
    let overallWeightedSum = 0;
    let overallWeightTotal = 0;

    for (const objType of objectTypes) {
      const weights = FIELD_WEIGHTS[objType] || {};
      const fieldsToCheck = Object.keys(weights);

      apiCalls++;
      let records: CrmRecord[] = [];
      try {
        const resp = await ctx.rateLimiter.add(() =>
          (ctx.hubspotClient.crm as any)[objType].basicApi.getPage(
            Math.min(input.sampleSize, 200), undefined, fieldsToCheck,
          ),
        );
        records = (resp.results || []).map((r: any) => ({
          id: r.id, properties: r.properties, createdAt: r.createdAt || '',
        }));
      } catch { continue; }

      const fieldBreakdown: z.infer<typeof DataQualityDimension>['completeness']['byObjectType'][0]['fieldBreakdown'] = [];
      let objWeightedSum = 0;
      let objWeightTotal = 0;

      for (const field of fieldsToCheck) {
        const weight = weights[field] || 1;
        const populated = records.filter(
          (r) => r.properties[field] != null && r.properties[field] !== '',
        ).length;
        const pct = records.length > 0 ? Math.round((populated / records.length) * 100) : 0;
        const weightedScore = Math.round(pct * weight / 10);

        fieldBreakdown.push({ field, populatedPercent: pct, weight, weightedScore });
        objWeightedSum += pct * weight;
        objWeightTotal += 100 * weight;
      }

      const completenessPercent = objWeightTotal > 0 ? Math.round((objWeightedSum / objWeightTotal) * 100) : 0;
      completenessResults.push({ objectType: objType, completenessPercent, fieldBreakdown });
      overallWeightedSum += objWeightedSum;
      overallWeightTotal += objWeightTotal;
    }

    const overallCompleteness = overallWeightTotal > 0 ? Math.round((overallWeightedSum / overallWeightTotal) * 100) : 0;

    // ── Consistency Checks ───────────────────────────────────────────────
    apiCalls++;
    let contactRecords: CrmRecord[] = [];
    try {
      const resp = await ctx.rateLimiter.add(() =>
        (ctx.hubspotClient.crm as any).contacts.basicApi.getPage(
          Math.min(input.sampleSize, 200), undefined,
          ['email', 'phone', 'city', 'state', 'country', 'lastmodifieddate', 'createdate'],
        ),
      );
      contactRecords = (resp.results || []).map((r: any) => ({
        id: r.id, properties: r.properties, createdAt: r.createdAt || '',
      }));
    } catch { /* graceful degradation */ }

    let emailFormatIssues = 0;
    let phoneFormatIssues = 0;
    let addressInconsistencies = 0;
    let malformedEmails = 0;
    let impossibleDates = 0;
    let suspiciousPatterns = 0;
    const sampleConsistencyIssues: z.infer<typeof DataQualityDimension>['consistency']['sampleIssues'] = [];
    const sampleInvalid: z.infer<typeof DataQualityDimension>['invalidData']['sampleInvalid'] = [];

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const phoneDigitRegex = /\d/g;

    for (const record of contactRecords) {
      // Email format checks
      const email = record.properties.email;
      if (email) {
        if (!emailRegex.test(email)) {
          malformedEmails++;
          emailFormatIssues++;
          if (sampleInvalid.length < 10) {
            sampleInvalid.push({ recordId: record.id, field: 'email', value: email, reason: 'Malformed email format' });
          }
        } else if (email !== email.toLowerCase()) {
          emailFormatIssues++;
          if (sampleConsistencyIssues.length < 10) {
            sampleConsistencyIssues.push({
              recordId: record.id, field: 'email', currentValue: email,
              issue: 'Email contains uppercase characters', suggestedFix: email.toLowerCase(),
            });
          }
        }
      }

      // Phone format checks
      const phone = record.properties.phone;
      if (phone) {
        const digits = phone.match(phoneDigitRegex);
        if (!digits || digits.length < 7) {
          phoneFormatIssues++;
          if (sampleConsistencyIssues.length < 15) {
            sampleConsistencyIssues.push({
              recordId: record.id, field: 'phone', currentValue: phone,
              issue: 'Phone number has fewer than 7 digits', suggestedFix: null,
            });
          }
        } else if (digits.length > 15) {
          phoneFormatIssues++;
          suspiciousPatterns++;
        }
      }

      // Address consistency
      const state = record.properties.state;
      if (state && state.length === 2 && state !== state.toUpperCase()) {
        addressInconsistencies++;
        if (sampleConsistencyIssues.length < 20) {
          sampleConsistencyIssues.push({
            recordId: record.id, field: 'state', currentValue: state,
            issue: 'State code should be uppercase', suggestedFix: state.toUpperCase(),
          });
        }
      }

      // Impossible dates
      const createDate = record.properties.createdate;
      if (createDate) {
        const d = new Date(createDate);
        if (d.getTime() > Date.now() + 86400000 || d.getFullYear() < 2000) {
          impossibleDates++;
          if (sampleInvalid.length < 15) {
            sampleInvalid.push({
              recordId: record.id, field: 'createdate', value: createDate,
              reason: d.getTime() > Date.now() ? 'Date is in the future' : 'Date is unreasonably old (pre-2000)',
            });
          }
        }
      }

      // Suspicious patterns: test/fake data
      const emailLower = email?.toLowerCase() || '';
      if (emailLower.includes('test@') || emailLower.includes('fake@') ||
          emailLower.includes('asdf') || emailLower.includes('xxx@') ||
          emailLower === 'a@b.com' || emailLower.startsWith('test.')) {
        suspiciousPatterns++;
      }
    }

    // ── Freshness Analysis ───────────────────────────────────────────────
    const ageBuckets = { last30Days: 0, last90Days: 0, last180Days: 0, last365Days: 0, older: 0 };
    let totalDaysSinceUpdate = 0;
    let freshRecordCount = 0;

    for (const record of contactRecords) {
      const lastMod = record.properties.lastmodifieddate;
      if (!lastMod) { ageBuckets.older++; continue; }
      const daysSince = (Date.now() - new Date(lastMod).getTime()) / 86400000;
      totalDaysSinceUpdate += daysSince;
      freshRecordCount++;

      if (daysSince <= 30) ageBuckets.last30Days++;
      else if (daysSince <= 90) ageBuckets.last90Days++;
      else if (daysSince <= 180) ageBuckets.last180Days++;
      else if (daysSince <= 365) ageBuckets.last365Days++;
      else ageBuckets.older++;
    }

    // Find stalest object type
    let stalestObjectType = 'contacts'; // default
    let maxAvgAge = freshRecordCount > 0 ? totalDaysSinceUpdate / freshRecordCount : 0;

    for (const objType of ['companies', 'deals'] as const) {
      apiCalls++;
      try {
        const resp = await ctx.rateLimiter.add(() =>
          (ctx.hubspotClient.crm as any)[objType].basicApi.getPage(
            50, undefined, ['lastmodifieddate'],
          ),
        );
        const recs = (resp.results || []) as Array<{ properties: Record<string, string | null> }>;
        let sum = 0; let count = 0;
        for (const r of recs) {
          if (r.properties.lastmodifieddate) {
            sum += (Date.now() - new Date(r.properties.lastmodifieddate).getTime()) / 86400000;
            count++;
          }
        }
        if (count > 0 && sum / count > maxAvgAge) {
          maxAvgAge = sum / count;
          stalestObjectType = objType;
        }
      } catch { /* continue */ }
    }

    // ── Duplicate Rate Estimation ────────────────────────────────────────
    // Sample-based estimation: check for duplicate emails in contact sample
    const emailSet = new Set<string>();
    let dupCount = 0;
    for (const r of contactRecords) {
      const email = r.properties.email?.toLowerCase().trim();
      if (email) {
        if (emailSet.has(email)) dupCount++;
        else emailSet.add(email);
      }
    }
    const estimatedDupRate = contactRecords.length > 0 ? Math.round((dupCount / contactRecords.length) * 100) : 0;

    // ── Compute dimension score ──────────────────────────────────────────
    const completenessPenalty = Math.max(0, BENCHMARKS.dataQuality.completenessTarget - overallCompleteness);
    const consistencyPenalty = Math.min(20, (emailFormatIssues + phoneFormatIssues + addressInconsistencies) * 0.5);
    const freshnessPenalty = Math.min(20, (ageBuckets.older / Math.max(1, contactRecords.length)) * 40);
    const dupPenalty = Math.min(15, estimatedDupRate * 2);
    const invalidPenalty = Math.min(15, (malformedEmails + impossibleDates + suspiciousPatterns) * 0.5);

    const dqScore = Math.max(0, Math.min(100, Math.round(
      100 - completenessPenalty * 0.4 - consistencyPenalty - freshnessPenalty - dupPenalty - invalidPenalty,
    )));

    return {
      data: {
        score: dqScore,
        completeness: { overall: overallCompleteness, byObjectType: completenessResults },
        consistency: {
          emailFormatIssues, phoneFormatIssues, addressInconsistencies,
          sampleIssues: sampleConsistencyIssues,
        },
        freshness: {
          staleRecords: ageBuckets,
          avgDaysSinceUpdate: freshRecordCount > 0 ? Math.round(totalDaysSinceUpdate / freshRecordCount) : 0,
          stalestObjectType,
        },
        duplicateEstimate: {
          estimatedRate: estimatedDupRate,
          estimatedCount: dupCount,
          methodology: `Sample-based: checked ${contactRecords.length} contacts for exact email duplicates`,
        },
        invalidData: {
          malformedEmails, impossibleDates, suspiciousPatterns,
          sampleInvalid,
        },
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: SALES PERFORMANCE
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditSalesPerformance(
    ctx: SkillContext, input: In, periodStart: Date, prevPeriodStart: Date, _incr: () => void,
  ): Promise<{ data: z.infer<typeof SalesPerformanceDimension>; apiCalls: number }> {
    let apiCalls = 0;

    // ── Pipelines & Stages ───────────────────────────────────────────────
    apiCalls++;
    const pipelinesResp = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.crm.pipelines.pipelinesApi.getAll('deals'),
    );
    const pipelines = pipelinesResp.results || [];

    // Stage distribution with deal rot detection
    const stageData: z.infer<typeof SalesPerformanceDimension>['pipeline']['stages'] = [];
    const stageSkips: z.infer<typeof SalesPerformanceDimension>['pipeline']['stageSkipDetection'] = [];
    let totalDealRot = 0;
    let totalDealRotValue = 0;
    let totalRotAge = 0;

    for (const pipeline of pipelines) {
      const stages = pipeline.stages || [];
      const stageOrder = stages.map((s) => s.id);

      for (const stage of stages) {
        if (stage.id === 'closedwon' || stage.id === 'closedlost') continue;

        apiCalls++;
        try {
          const stageResp = await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.crm.deals.searchApi.doSearch({
              filterGroups: [{ filters: [
                { propertyName: 'pipeline', operator: 'EQ', value: pipeline.id },
                { propertyName: 'dealstage', operator: 'EQ', value: stage.id },
              ] }],
              properties: ['amount', 'createdate', 'dealname', 'hs_date_entered_' + stage.id],
              limit: 100, after: '0', sorts: [],
            }),
          );

          const deals = stageResp.results;
          let totalAge = 0;

          for (const deal of deals) {
            const entered = deal.properties['hs_date_entered_' + stage.id] || deal.properties.createdate;
            const ageDays = entered ? (Date.now() - new Date(entered).getTime()) / 86400000 : 0;
            totalAge += ageDays;

            // Deal rot detection
            if (ageDays > BENCHMARKS.sales.dealRotThresholdDays) {
              totalDealRot++;
              totalDealRotValue += parseFloat(deal.properties.amount || '0');
              totalRotAge += ageDays;
            }
          }

          stageData.push({
            pipelineId: pipeline.id,
            pipelineName: pipeline.label,
            stageName: stage.label,
            stageId: stage.id,
            dealCount: stageResp.total,
            totalValue: Math.round(deals.reduce((sum, d) => sum + parseFloat(d.properties.amount || '0'), 0)),
            avgAgeInDays: deals.length > 0 ? Math.round(totalAge / deals.length) : 0,
            benchmarkDistribution: null,
          });
        } catch { /* skip stage */ }
      }

      // Stage skip detection — check recently won deals for stage skips
      apiCalls++;
      try {
        const recentWon = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.deals.searchApi.doSearch({
            filterGroups: [{ filters: [
              { propertyName: 'pipeline', operator: 'EQ', value: pipeline.id },
              { propertyName: 'dealstage', operator: 'EQ', value: 'closedwon' },
              { propertyName: 'closedate', operator: 'GTE', value: periodStart.toISOString() },
            ] }],
            properties: ['dealname', ...stageOrder.map((s) => 'hs_date_entered_' + s)],
            limit: 50, after: '0', sorts: [],
          }),
        );

        for (const deal of recentWon.results) {
          const enteredStages = stageOrder.filter(
            (s) => deal.properties['hs_date_entered_' + s] != null,
          );
          // Check for gaps in stage progression
          for (let i = 0; i < enteredStages.length - 1; i++) {
            const currentIdx = stageOrder.indexOf(enteredStages[i]);
            const nextIdx = stageOrder.indexOf(enteredStages[i + 1]);
            if (nextIdx - currentIdx > 1 && stageSkips.length < 20) {
              stageSkips.push({
                dealId: deal.id,
                dealName: deal.properties.dealname || `Deal ${deal.id}`,
                skippedFrom: stages[currentIdx]?.label || enteredStages[i],
                skippedTo: stages[nextIdx]?.label || enteredStages[i + 1],
              });
            }
          }
        }
      } catch { /* optional */ }
    }

    // ── Win/Loss Analysis ────────────────────────────────────────────────
    apiCalls++;
    const wonResp = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.crm.deals.searchApi.doSearch({
        filterGroups: [{ filters: [
          { propertyName: 'dealstage', operator: 'EQ', value: 'closedwon' },
          { propertyName: 'closedate', operator: 'GTE', value: periodStart.toISOString() },
        ] }],
        properties: ['amount', 'closedate', 'createdate', 'hubspot_owner_id'],
        limit: 100, after: '0', sorts: [],
      }),
    );
    const wonDeals = wonResp.results;
    const wonTotal = wonResp.total;
    const totalRevenue = wonDeals.reduce((sum, d) => sum + parseFloat(d.properties.amount || '0'), 0);

    apiCalls++;
    const lostResp = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.crm.deals.searchApi.doSearch({
        filterGroups: [{ filters: [
          { propertyName: 'dealstage', operator: 'EQ', value: 'closedlost' },
          { propertyName: 'closedate', operator: 'GTE', value: periodStart.toISOString() },
        ] }],
        properties: ['amount'], limit: 1, after: '0', sorts: [],
      }),
    );

    apiCalls++;
    const openResp = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.crm.deals.searchApi.doSearch({
        filterGroups: [{ filters: [
          { propertyName: 'dealstage', operator: 'NEQ', value: 'closedwon' },
          { propertyName: 'dealstage', operator: 'NEQ', value: 'closedlost' },
        ] }],
        properties: ['amount'], limit: 1, after: '0', sorts: [],
      }),
    );

    const winRate = (wonTotal + lostResp.total) > 0 ? Math.round((wonTotal / (wonTotal + lostResp.total)) * 100) : 0;
    const avgDealSize = wonTotal > 0 ? Math.round(totalRevenue / wonTotal) : 0;

    // Sales cycle
    const cycleDays: number[] = [];
    for (const deal of wonDeals) {
      if (deal.properties.createdate && deal.properties.closedate) {
        cycleDays.push((new Date(deal.properties.closedate).getTime() - new Date(deal.properties.createdate).getTime()) / 86400000);
      }
    }
    cycleDays.sort((a, b) => a - b);
    const avgCycleDays = cycleDays.length > 0 ? Math.round(cycleDays.reduce((a, b) => a + b, 0) / cycleDays.length) : 0;

    // ── Rep Distribution (statistical, not individual shaming) ───────────
    const repRevenue = new Map<string, number>();
    for (const deal of wonDeals) {
      const ownerId = deal.properties.hubspot_owner_id || 'unassigned';
      repRevenue.set(ownerId, (repRevenue.get(ownerId) || 0) + parseFloat(deal.properties.amount || '0'));
    }

    const revenues = [...repRevenue.values()].sort((a, b) => a - b);
    const totalReps = revenues.length;
    const medianRevenue = totalReps > 0 ? Math.round(revenues[Math.floor(totalReps / 2)]) : 0;
    const meanRevenue = totalReps > 0 ? Math.round(revenues.reduce((a, b) => a + b, 0) / totalReps) : 0;
    const variance = totalReps > 0
      ? revenues.reduce((sum, v) => sum + Math.pow(v - meanRevenue, 2), 0) / totalReps : 0;
    const stdDevRevenue = Math.round(Math.sqrt(variance));
    const topQuartileThreshold = totalReps >= 4 ? Math.round(revenues[Math.floor(totalReps * 0.75)]) : meanRevenue;
    const bottomQuartileThreshold = totalReps >= 4 ? Math.round(revenues[Math.floor(totalReps * 0.25)]) : meanRevenue;

    // Gini coefficient for revenue inequality
    const gini = this.computeGiniCoefficient(revenues);

    const distributionNote = gini > 0.6
      ? 'Revenue is highly concentrated among a few reps — consider enablement programs and territory rebalancing'
      : gini > 0.4
        ? 'Moderate revenue concentration — some reps significantly outperform others'
        : 'Revenue is relatively evenly distributed across the team';

    // ── Period Comparison ────────────────────────────────────────────────
    let periodComparison: z.infer<typeof SalesPerformanceDimension>['periodComparison'] = null;
    if (input.compareToLastPeriod) {
      apiCalls += 2;
      try {
        const prevWon = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.deals.searchApi.doSearch({
            filterGroups: [{ filters: [
              { propertyName: 'dealstage', operator: 'EQ', value: 'closedwon' },
              { propertyName: 'closedate', operator: 'GTE', value: prevPeriodStart.toISOString() },
              { propertyName: 'closedate', operator: 'LT', value: periodStart.toISOString() },
            ] }],
            properties: ['amount', 'createdate', 'closedate'], limit: 100, after: '0', sorts: [],
          }),
        );
        const prevLost = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.deals.searchApi.doSearch({
            filterGroups: [{ filters: [
              { propertyName: 'dealstage', operator: 'EQ', value: 'closedlost' },
              { propertyName: 'closedate', operator: 'GTE', value: prevPeriodStart.toISOString() },
              { propertyName: 'closedate', operator: 'LT', value: periodStart.toISOString() },
            ] }],
            properties: ['amount'], limit: 1, after: '0', sorts: [],
          }),
        );

        const prevRevenue = prevWon.results.reduce((s, d) => s + parseFloat(d.properties.amount || '0'), 0);
        const prevWinRate = (prevWon.total + prevLost.total) > 0
          ? Math.round((prevWon.total / (prevWon.total + prevLost.total)) * 100) : 0;

        let prevAvgCycle = 0;
        const prevCycles: number[] = [];
        for (const d of prevWon.results) {
          if (d.properties.createdate && d.properties.closedate) {
            prevCycles.push((new Date(d.properties.closedate).getTime() - new Date(d.properties.createdate).getTime()) / 86400000);
          }
        }
        if (prevCycles.length > 0) {
          prevAvgCycle = Math.round(prevCycles.reduce((a, b) => a + b, 0) / prevCycles.length);
        }

        periodComparison = {
          revenueChange: prevRevenue > 0 ? Math.round(((totalRevenue - prevRevenue) / prevRevenue) * 100) : 0,
          dealCountChange: prevWon.total > 0 ? Math.round(((wonTotal - prevWon.total) / prevWon.total) * 100) : 0,
          winRateChange: winRate - prevWinRate,
          cycleDaysChange: prevAvgCycle > 0 ? avgCycleDays - prevAvgCycle : 0,
        };
      } catch { /* optional */ }
    }

    // ── Score ────────────────────────────────────────────────────────────
    const winRatePenalty = Math.max(0, BENCHMARKS.sales.winRate - winRate) * 0.8;
    const cyclePenalty = avgCycleDays > BENCHMARKS.sales.avgCycleDays
      ? Math.min(20, (avgCycleDays - BENCHMARKS.sales.avgCycleDays) * 0.3) : 0;
    const rotPenalty = Math.min(20, totalDealRot * 0.5);
    const skipPenalty = Math.min(10, stageSkips.length * 0.5);

    const salesScore = Math.max(0, Math.min(100, Math.round(
      100 - winRatePenalty - cyclePenalty - rotPenalty - skipPenalty,
    )));

    return {
      data: {
        score: salesScore,
        pipeline: {
          totalPipelines: pipelines.length,
          stages: stageData,
          stageSkipDetection: stageSkips,
          dealRot: {
            count: totalDealRot,
            totalValue: Math.round(totalDealRotValue),
            avgDaysStale: totalDealRot > 0 ? Math.round(totalRotAge / totalDealRot) : 0,
            threshold: BENCHMARKS.sales.dealRotThresholdDays,
          },
        },
        winLoss: {
          winRate,
          winRateBenchmark: BENCHMARKS.sales.winRate,
          totalWon: wonTotal,
          totalLost: lostResp.total,
          totalOpen: openResp.total,
          totalRevenue: Math.round(totalRevenue),
          avgDealSize,
          avgSalesCycleDays: avgCycleDays,
        },
        repDistribution: {
          totalReps, medianRevenue, meanRevenue, stdDevRevenue,
          topQuartileThreshold, bottomQuartileThreshold,
          giniCoefficient: gini, distributionNote,
        },
        periodComparison,
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: MARKETING HEALTH
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditMarketingHealth(
    ctx: SkillContext, input: In, periodStart: Date, _incr: () => void,
  ): Promise<{ data: z.infer<typeof MarketingHealthDimension>; apiCalls: number }> {
    let apiCalls = 0;

    // ── Email Deliverability ─────────────────────────────────────────────
    let emailMetrics = {
      bounceRate: 0, spamRate: 0, unsubscribeRate: 0, openRate: 0, clickRate: 0,
      unsubscribeTrend: 'unknown' as const, healthVerdict: 'Insufficient data to assess email deliverability',
    };

    apiCalls++;
    try {
      const emailResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'GET',
          path: '/marketing/v3/emails/statistics',
        }),
      );
      const emailStats = await (emailResp as Response).json() as any;

      if (emailStats) {
        const sent = emailStats.counters?.sent || 0;
        const bounced = emailStats.counters?.bounced || 0;
        const spam = emailStats.counters?.spamreport || 0;
        const unsub = emailStats.counters?.unsubscribed || 0;
        const opened = emailStats.counters?.open || 0;
        const clicked = emailStats.counters?.click || 0;

        const bounceRate = sent > 0 ? Math.round((bounced / sent) * 1000) / 10 : 0;
        const spamRate = sent > 0 ? Math.round((spam / sent) * 1000) / 10 : 0;
        const unsubRate = sent > 0 ? Math.round((unsub / sent) * 1000) / 10 : 0;
        const openRate = sent > 0 ? Math.round((opened / sent) * 1000) / 10 : 0;
        const clickRate = sent > 0 ? Math.round((clicked / sent) * 1000) / 10 : 0;

        let verdict = 'Healthy';
        if (bounceRate > 5) verdict = 'Critical: bounce rate exceeds 5% — risk of domain blacklisting';
        else if (bounceRate > BENCHMARKS.marketing.emailBounceRate) verdict = 'Warning: bounce rate above benchmark';
        else if (spamRate > BENCHMARKS.marketing.emailSpamRate) verdict = 'Warning: spam complaint rate above benchmark';

        emailMetrics = {
          bounceRate, spamRate, unsubscribeRate: unsubRate, openRate, clickRate,
          unsubscribeTrend: 'unknown', healthVerdict: verdict,
        };
      }
    } catch { /* deliverability data unavailable */ }

    // ── List Hygiene ─────────────────────────────────────────────────────
    let listHygiene = {
      totalLists: 0, activeLists: 0, staleLists: 0, oversizedLists: 0, emptyLists: 0,
      recommendations: [] as string[],
    };

    apiCalls++;
    try {
      const listsResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/contacts/v1/lists?count=250' }),
      );
      const listsData = await (listsResp as Response).json() as any;
      const lists = listsData.lists || [];

      let staleLists = 0;
      let oversizedLists = 0;
      let emptyLists = 0;

      for (const list of lists) {
        const memberCount = list.metaData?.size || 0;
        const lastUsed = list.metaData?.lastProcessingStateChangeAt;

        if (memberCount === 0) emptyLists++;
        if (memberCount > 100000) oversizedLists++;
        if (lastUsed) {
          const daysSince = (Date.now() - new Date(lastUsed).getTime()) / 86400000;
          if (daysSince > 90) staleLists++;
        }
      }

      const listRecs: string[] = [];
      if (emptyLists > 0) listRecs.push(`Delete ${emptyLists} empty lists to reduce clutter`);
      if (staleLists > 0) listRecs.push(`Review ${staleLists} lists not used in 90+ days`);
      if (oversizedLists > 0) listRecs.push(`${oversizedLists} lists exceed 100K contacts — consider segmenting`);

      listHygiene = {
        totalLists: lists.length,
        activeLists: lists.length - staleLists,
        staleLists, oversizedLists, emptyLists,
        recommendations: listRecs,
      };
    } catch { /* lists data unavailable */ }

    // ── Form Performance ─────────────────────────────────────────────────
    let formPerformance = {
      totalForms: 0, avgConversionRate: 0,
      conversionBenchmark: BENCHMARKS.marketing.formConversionRate,
      topForms: [] as Array<{ name: string; submissions: number; conversionRate: number }>,
      underperformingForms: [] as Array<{ name: string; views: number; submissions: number; conversionRate: number }>,
    };

    apiCalls++;
    try {
      const formsResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/forms/v2/forms' }),
      );
      const forms = await (formsResp as Response).json() as any[];

      if (Array.isArray(forms) && forms.length > 0) {
        let totalConvRate = 0;
        let formCount = 0;
        const formStats: Array<{ name: string; views: number; submissions: number; conversionRate: number }> = [];

        for (const form of forms) {
          const views = form.views || 0;
          const subs = form.submissions || 0;
          const rate = views > 0 ? Math.round((subs / views) * 1000) / 10 : 0;
          if (views > 0) {
            totalConvRate += rate;
            formCount++;
          }
          formStats.push({ name: form.name || 'Unnamed Form', views, submissions: subs, conversionRate: rate });
        }

        formStats.sort((a, b) => b.conversionRate - a.conversionRate);

        formPerformance = {
          totalForms: forms.length,
          avgConversionRate: formCount > 0 ? Math.round(totalConvRate / formCount * 10) / 10 : 0,
          conversionBenchmark: BENCHMARKS.marketing.formConversionRate,
          topForms: formStats.filter((f) => f.conversionRate > 0).slice(0, 5).map(({ name, submissions, conversionRate }) => ({ name, submissions, conversionRate })),
          underperformingForms: formStats.filter((f) => f.views > 50 && f.conversionRate < 1).slice(0, 5),
        };
      }
    } catch { /* forms data unavailable */ }

    // ── Workflow Efficiency ───────────────────────────────────────────────
    let workflowEfficiency = {
      totalEnrolled: 0, totalCompleted: 0, completionRate: 0, errorCount: 0, errorRate: 0,
    };

    apiCalls++;
    try {
      const wfResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/automation/v3/workflows' }),
      );
      const wfData = await (wfResp as Response).json() as any;
      const workflows = wfData.workflows || [];

      let enrolled = 0; let completed = 0; let errors = 0;
      for (const wf of workflows) {
        if (!wf.enabled) continue;
        enrolled += wf.enrollmentCount || 0;
        completed += wf.completedCount || 0;
        errors += wf.errorCount || 0;
      }

      workflowEfficiency = {
        totalEnrolled: enrolled,
        totalCompleted: completed,
        completionRate: enrolled > 0 ? Math.round((completed / enrolled) * 100) : 0,
        errorCount: errors,
        errorRate: enrolled > 0 ? Math.round((errors / enrolled) * 1000) / 10 : 0,
      };
    } catch { /* workflows data unavailable */ }

    // ── Score ────────────────────────────────────────────────────────────
    let score = 100;
    if (emailMetrics.bounceRate > BENCHMARKS.marketing.emailBounceRate) score -= 15;
    if (emailMetrics.spamRate > BENCHMARKS.marketing.emailSpamRate) score -= 20;
    if (listHygiene.staleLists > 10) score -= 10;
    if (listHygiene.emptyLists > 5) score -= 5;
    if (formPerformance.avgConversionRate < BENCHMARKS.marketing.formConversionRate && formPerformance.totalForms > 0) score -= 10;
    if (workflowEfficiency.errorRate > BENCHMARKS.automation.workflowErrorRateMax) score -= 15;
    if (workflowEfficiency.completionRate < BENCHMARKS.automation.enrollmentCompletionMin && workflowEfficiency.totalEnrolled > 0) score -= 10;
    score = Math.max(0, Math.min(100, score));

    return {
      data: {
        score,
        emailDeliverability: {
          bounceRate: emailMetrics.bounceRate,
          bounceRateBenchmark: BENCHMARKS.marketing.emailBounceRate,
          spamRate: emailMetrics.spamRate,
          unsubscribeRate: emailMetrics.unsubscribeRate,
          unsubscribeTrend: emailMetrics.unsubscribeTrend,
          openRate: emailMetrics.openRate,
          clickRate: emailMetrics.clickRate,
          healthVerdict: emailMetrics.healthVerdict,
        },
        listHygiene,
        formPerformance,
        workflowEfficiency,
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: AUTOMATION AUDIT
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditAutomation(
    ctx: SkillContext, _input: In, _incr: () => void,
  ): Promise<{ data: z.infer<typeof AutomationAuditDimension>; apiCalls: number }> {
    let apiCalls = 0;

    apiCalls++;
    let workflows: any[] = [];
    try {
      const wfResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/automation/v3/workflows' }),
      );
      const wfData = await (wfResp as Response).json() as any;
      workflows = wfData.workflows || [];
    } catch {
      return {
        data: {
          score: 50,
          overview: { totalWorkflows: 0, activeWorkflows: 0, inactiveWorkflows: 0, activeRate: 0 },
          errorProne: [],
          enrollmentAnomalies: [],
          suppressionListHealth: { totalSuppressed: 0, suppressionGrowthRate: null, recommendation: 'Unable to access workflow data' },
        },
        apiCalls,
      };
    }

    const active = workflows.filter((w) => w.enabled);
    const inactive = workflows.filter((w) => !w.enabled);

    // Error-prone workflows
    const errorProne = workflows
      .filter((w) => w.enabled && (w.errorCount || 0) > 0)
      .map((w) => {
        const enrolled = w.enrollmentCount || 1;
        return {
          workflowId: String(w.id),
          workflowName: w.name || `Workflow ${w.id}`,
          errorCount: w.errorCount || 0,
          errorRate: Math.round(((w.errorCount || 0) / enrolled) * 1000) / 10,
          lastError: w.lastError || null,
        };
      })
      .sort((a, b) => b.errorRate - a.errorRate)
      .slice(0, 10);

    // Enrollment anomalies (extremely high or zero enrollment for active workflows)
    const enrollmentAnomalies: z.infer<typeof AutomationAuditDimension>['enrollmentAnomalies'] = [];
    const avgEnrollment = active.length > 0
      ? active.reduce((s, w) => s + (w.enrollmentCount || 0), 0) / active.length : 0;

    for (const wf of active) {
      const enrolled = wf.enrollmentCount || 0;
      if (enrolled === 0) {
        enrollmentAnomalies.push({
          workflowId: String(wf.id), workflowName: wf.name || `Workflow ${wf.id}`,
          enrollmentCount: 0, anomalyType: 'zero_enrollment',
          detail: 'Active workflow with zero enrollments — may be misconfigured or have overly restrictive triggers',
        });
      } else if (avgEnrollment > 0 && enrolled > avgEnrollment * 10) {
        enrollmentAnomalies.push({
          workflowId: String(wf.id), workflowName: wf.name || `Workflow ${wf.id}`,
          enrollmentCount: enrolled, anomalyType: 'excessive_enrollment',
          detail: `Enrollment (${enrolled}) is ${Math.round(enrolled / avgEnrollment)}x the average — check for overly broad triggers`,
        });
      }
    }

    // Suppression list health
    let suppressionTotal = 0;
    apiCalls++;
    try {
      const suppressResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/email/v1/subscriptions/timeline' }),
      );
      const suppressData = await (suppressResp as Response).json() as any;
      suppressionTotal = suppressData.total || 0;
    } catch { /* optional */ }

    // Score
    const errorRateAvg = active.length > 0
      ? errorProne.reduce((s, e) => s + e.errorRate, 0) / Math.max(1, errorProne.length) : 0;
    const inactiveRatio = workflows.length > 0 ? inactive.length / workflows.length : 0;

    let score = 100;
    if (errorRateAvg > 10) score -= 25;
    else if (errorRateAvg > 5) score -= 15;
    if (inactiveRatio > 0.5) score -= 15;
    if (enrollmentAnomalies.length > 5) score -= 10;
    score = Math.max(0, Math.min(100, score));

    return {
      data: {
        score,
        overview: {
          totalWorkflows: workflows.length,
          activeWorkflows: active.length,
          inactiveWorkflows: inactive.length,
          activeRate: workflows.length > 0 ? Math.round((active.length / workflows.length) * 100) : 0,
        },
        errorProne,
        enrollmentAnomalies: enrollmentAnomalies.slice(0, 10),
        suppressionListHealth: {
          totalSuppressed: suppressionTotal,
          suppressionGrowthRate: null,
          recommendation: suppressionTotal > 10000
            ? 'Large suppression list — review for potential deliverability improvement opportunities'
            : null,
        },
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: INTEGRATION HEALTH
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditIntegrations(
    ctx: SkillContext, input: In, _incr: () => void,
  ): Promise<{ data: z.infer<typeof IntegrationHealthDimension>; apiCalls: number }> {
    let apiCalls = 0;
    const tierLimits = PORTAL_TIER_LIMITS[input.portalTier];
    const connectedIntegrations: z.infer<typeof IntegrationHealthDimension>['connectedIntegrations'] = [];
    const dataFlowIssues: string[] = [];

    // Fetch connected integrations
    apiCalls++;
    try {
      const intResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/integrations/v1/me/integrations' }),
      );
      const intData = await (intResp as Response).json() as any;
      const integrations = Array.isArray(intData) ? intData : intData.results || [];

      for (const integ of integrations) {
        connectedIntegrations.push({
          name: integ.name || integ.appName || `Integration ${integ.id}`,
          status: integ.active ? 'active' : 'inactive',
          lastSyncTime: integ.lastSyncAt || null,
          syncErrorRate: integ.syncErrorRate || null,
        });

        if (integ.syncErrorRate && integ.syncErrorRate > 5) {
          dataFlowIssues.push(
            `${integ.name || integ.id} has a ${integ.syncErrorRate}% sync error rate — investigate data mapping issues`,
          );
        }
      }
    } catch {
      dataFlowIssues.push('Unable to access integrations API — check integration scopes');
    }

    // API usage check
    let apiUsage: z.infer<typeof IntegrationHealthDimension>['apiUsage'] = {
      dailyCallsUsed: null,
      dailyCallLimit: tierLimits.apiCallsPerDay,
      utilizationPercent: null,
      riskLevel: 'low',
    };

    apiCalls++;
    try {
      const usageResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/integrations/v1/limit/daily' }),
      );
      const usageData = await (usageResp as Response).json() as any;

      if (usageData) {
        const used = usageData.currentUsage || usageData.usageCurrent || 0;
        const limit = usageData.usageLimit || tierLimits.apiCallsPerDay;
        const utilization = limit > 0 ? Math.round((used / limit) * 100) : 0;
        const riskLevel = utilization > 90 ? 'critical' as const
          : utilization > 70 ? 'high' as const
          : utilization > 50 ? 'medium' as const
          : 'low' as const;

        apiUsage = { dailyCallsUsed: used, dailyCallLimit: limit, utilizationPercent: utilization, riskLevel };
      }
    } catch { /* API usage data unavailable */ }

    // Score
    let score = 100;
    const errorIntegrations = connectedIntegrations.filter((i) => i.status === 'error');
    if (errorIntegrations.length > 0) score -= errorIntegrations.length * 15;
    if (apiUsage.riskLevel === 'critical') score -= 25;
    else if (apiUsage.riskLevel === 'high') score -= 15;
    if (dataFlowIssues.length > 0) score -= dataFlowIssues.length * 5;
    score = Math.max(0, Math.min(100, score));

    return {
      data: {
        score,
        connectedIntegrations,
        apiUsage,
        dataFlowIssues,
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: SECURITY & COMPLIANCE
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditSecurityCompliance(
    ctx: SkillContext, _input: In, _incr: () => void,
  ): Promise<{ data: z.infer<typeof SecurityComplianceDimension>; apiCalls: number }> {
    let apiCalls = 0;
    const INACTIVE_THRESHOLD_DAYS = 90;

    // ── User Audit ───────────────────────────────────────────────────────
    apiCalls++;
    let owners: any[] = [];
    try {
      const ownersResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.owners.defaultApi.getPage(),
      );
      owners = ownersResp.results || [];
    } catch { /* continue */ }

    const totalUsers = owners.length;
    const activeUsers = owners.filter((o) => !(o as any).archived).length;
    const inactiveUsers = totalUsers - activeUsers;

    // Attempt to detect super admins / over-permissioned users
    let superAdminCount = 0;
    apiCalls++;
    try {
      const rolesResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/settings/v3/users/roles' }),
      );
      const rolesData = await (rolesResp as Response).json() as any;
      const roles = rolesData.results || [];
      superAdminCount = roles.filter((r: any) => r.name?.toLowerCase().includes('super admin')).length;
    } catch {
      // Roles API may not be available — estimate from owners
      superAdminCount = Math.min(3, Math.ceil(totalUsers * 0.1)); // rough estimate
    }

    const overPermissionedRisk = superAdminCount > 5 ? 'high' as const
      : superAdminCount > 3 ? 'medium' as const
      : 'low' as const;

    const userRecommendations: string[] = [];
    if (inactiveUsers > 0) {
      userRecommendations.push(`Deactivate ${inactiveUsers} inactive user accounts to reduce security surface`);
    }
    if (superAdminCount > 3) {
      userRecommendations.push(`${superAdminCount} super admins detected — limit to 2-3 maximum following least-privilege principle`);
    }
    if (totalUsers > 0 && inactiveUsers / totalUsers > 0.3) {
      userRecommendations.push('Over 30% of users are inactive — conduct quarterly access reviews');
    }

    // ── GDPR / Privacy Indicators ────────────────────────────────────────
    const dataRetentionConcerns: string[] = [];

    // Check for old contacts without activity
    apiCalls++;
    try {
      const twoYearsAgo = new Date(Date.now() - 730 * 86400000).toISOString();
      const oldContactsResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.contacts.searchApi.doSearch({
          filterGroups: [{ filters: [
            { propertyName: 'lastmodifieddate', operator: 'LT', value: twoYearsAgo },
          ] }],
          properties: ['email'], limit: 1, after: '0', sorts: [],
        }),
      );
      if (oldContactsResp.total > 100) {
        dataRetentionConcerns.push(
          `${oldContactsResp.total} contacts have not been modified in 2+ years — review for GDPR data minimization compliance`,
        );
      }
    } catch { /* optional */ }

    // Check for double opt-in and cookie consent (heuristic)
    let hasDoubleOptIn: boolean | null = null;
    let hasCookieConsent: boolean | null = null;

    apiCalls++;
    try {
      const subResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/communication-preferences/v3/definitions' }),
      );
      const subData = await (subResp as Response).json() as any;
      // If subscription types exist, they likely have opt-in configured
      hasDoubleOptIn = Array.isArray(subData.subscriptionDefinitions) && subData.subscriptionDefinitions.length > 0;
    } catch { /* unable to determine */ }

    if (dataRetentionConcerns.length === 0) {
      dataRetentionConcerns.push('No significant data retention issues detected');
    }

    const complianceVerdict = dataRetentionConcerns.length > 1
      ? 'Action needed: review data retention policies and ensure GDPR compliance'
      : hasDoubleOptIn === false
        ? 'Warning: no subscription types configured — set up double opt-in for GDPR compliance'
        : 'Basic compliance indicators look reasonable — recommend a formal audit for certification';

    // ── Score ────────────────────────────────────────────────────────────
    let score = 100;
    if (inactiveUsers > 5) score -= 10;
    if (overPermissionedRisk === 'high') score -= 20;
    else if (overPermissionedRisk === 'medium') score -= 10;
    if (hasDoubleOptIn === false) score -= 15;
    if (dataRetentionConcerns.length > 1) score -= 15;
    score = Math.max(0, Math.min(100, score));

    return {
      data: {
        score,
        userAudit: {
          totalUsers, activeUsers, inactiveUsers,
          inactiveThresholdDays: INACTIVE_THRESHOLD_DAYS,
          superAdminCount, overPermissionedRisk,
          recommendations: userRecommendations,
        },
        gdprIndicators: {
          hasPrivacyPolicy: null, // Cannot be determined via API alone
          hasCookieConsent, hasDoubleOptIn,
          dataRetentionConcerns,
          complianceVerdict,
        },
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: SCORING & LIFECYCLE
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditScoringLifecycle(
    ctx: SkillContext, _input: In, periodStart: Date, _incr: () => void,
  ): Promise<{ data: z.infer<typeof ScoringLifecycleDimension>; apiCalls: number }> {
    let apiCalls = 0;

    const lifecycleOrder = ['subscriber', 'lead', 'marketingqualifiedlead', 'salesqualifiedlead', 'opportunity', 'customer', 'evangelist', 'other'];
    const lifecycleCounts: Array<{ stage: string; count: number; percentage: number }> = [];
    let totalContacts = 0;

    // ── Lifecycle Distribution ───────────────────────────────────────────
    for (const stage of lifecycleOrder) {
      apiCalls++;
      try {
        const resp = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.contacts.searchApi.doSearch({
            filterGroups: [{ filters: [
              { propertyName: 'lifecyclestage', operator: 'EQ', value: stage },
            ] }],
            properties: ['lifecyclestage'], limit: 1, after: '0', sorts: [],
          }),
        );
        lifecycleCounts.push({ stage, count: resp.total, percentage: 0 });
        totalContacts += resp.total;
      } catch {
        lifecycleCounts.push({ stage, count: 0, percentage: 0 });
      }
    }

    // Update percentages
    for (const lc of lifecycleCounts) {
      lc.percentage = totalContacts > 0 ? Math.round((lc.count / totalContacts) * 100) : 0;
    }

    // ── Stage Velocity ───────────────────────────────────────────────────
    // Measure time between lifecycle stage transitions using date_entered properties
    const stageVelocity: z.infer<typeof ScoringLifecycleDimension>['stageVelocity'] = [];
    const coreStages = ['lead', 'marketingqualifiedlead', 'salesqualifiedlead', 'opportunity', 'customer'];

    apiCalls++;
    try {
      const dateEnteredProps = coreStages.map((s) => `hs_lifecyclestage_${s}_date`);
      const velocitySample = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.contacts.searchApi.doSearch({
          filterGroups: [{ filters: [
            { propertyName: 'lifecyclestage', operator: 'EQ', value: 'customer' },
            { propertyName: 'createdate', operator: 'GTE', value: periodStart.toISOString() },
          ] }],
          properties: dateEnteredProps,
          limit: 100, after: '0', sorts: [],
        }),
      );

      for (let i = 0; i < coreStages.length - 1; i++) {
        const fromProp = `hs_lifecyclestage_${coreStages[i]}_date`;
        const toProp = `hs_lifecyclestage_${coreStages[i + 1]}_date`;
        const durations: number[] = [];

        for (const contact of velocitySample.results) {
          const fromDate = contact.properties[fromProp];
          const toDate = contact.properties[toProp];
          if (fromDate && toDate) {
            const days = (new Date(toDate).getTime() - new Date(fromDate).getTime()) / 86400000;
            if (days > 0 && days < 3650) durations.push(days); // Sanity: <10 years
          }
        }

        if (durations.length > 0) {
          durations.sort((a, b) => a - b);
          stageVelocity.push({
            fromStage: coreStages[i],
            toStage: coreStages[i + 1],
            avgDays: Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
            medianDays: Math.round(durations[Math.floor(durations.length / 2)]),
          });
        }
      }
    } catch { /* velocity data unavailable */ }

    // ── MQL-to-SQL Conversion ────────────────────────────────────────────
    const mqls = lifecycleCounts.find((l) => l.stage === 'marketingqualifiedlead')?.count || 0;
    const sqls = lifecycleCounts.find((l) => l.stage === 'salesqualifiedlead')?.count || 0;
    const mqlToSqlRate = mqls > 0 ? Math.round((sqls / mqls) * 100) : 0;

    // ── Biggest Funnel Leak ──────────────────────────────────────────────
    let biggestLeak: z.infer<typeof ScoringLifecycleDimension>['biggestFunnelLeak'] = null;
    let maxDropoff = 0;

    for (let i = 0; i < lifecycleCounts.length - 1; i++) {
      const current = lifecycleCounts[i];
      const next = lifecycleCounts[i + 1];
      if (current.count > 0 && next.count < current.count) {
        const dropoff = Math.round(((current.count - next.count) / current.count) * 100);
        if (dropoff > maxDropoff) {
          maxDropoff = dropoff;
          biggestLeak = { fromStage: current.stage, toStage: next.stage, dropoffRate: dropoff };
        }
      }
    }

    // ── Score ────────────────────────────────────────────────────────────
    let score = 100;
    if (mqlToSqlRate < BENCHMARKS.funnel.mqlToSql && mqls > 0) score -= 15;
    if (biggestLeak && biggestLeak.dropoffRate > 80) score -= 20;
    else if (biggestLeak && biggestLeak.dropoffRate > 60) score -= 10;
    if (stageVelocity.length === 0) score -= 10; // No velocity data suggests tracking gaps
    score = Math.max(0, Math.min(100, score));

    return {
      data: {
        score,
        lifecycleDistribution: lifecycleCounts.filter((l) => l.count > 0),
        stageVelocity,
        mqlToSqlConversion: {
          rate: mqlToSqlRate,
          benchmark: BENCHMARKS.funnel.mqlToSql,
          gap: mqlToSqlRate - BENCHMARKS.funnel.mqlToSql,
          trend: 'unknown',
        },
        biggestFunnelLeak: biggestLeak,
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DIMENSION: CONTENT & CMS
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private async auditContentCms(
    ctx: SkillContext, _input: In, periodStart: Date, _incr: () => void,
  ): Promise<{ data: z.infer<typeof ContentCmsDimension>; apiCalls: number }> {
    let apiCalls = 0;

    // ── Blog Performance ─────────────────────────────────────────────────
    let blogPerformance: z.infer<typeof ContentCmsDimension>['blogPerformance'] = null;

    apiCalls++;
    try {
      const blogResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/cms/v3/blogs/posts?limit=100&sort=-publishDate' }),
      );
      const blogData = await (blogResp as Response).json() as any;
      const posts = blogData.results || [];

      const postsInPeriod = posts.filter(
        (p: any) => p.publishDate && new Date(p.publishDate) >= periodStart,
      ).length;

      const totalViews = posts.reduce((sum: number, p: any) => sum + (p.views || 0), 0);
      const avgViews = posts.length > 0 ? Math.round(totalViews / posts.length) : 0;

      // Determine publishing frequency
      let publishingFrequency = 'unknown';
      if (postsInPeriod > 0) {
        const monthsCovered = Math.max(1, Math.round((Date.now() - periodStart.getTime()) / (30 * 86400000)));
        const postsPerMonth = postsInPeriod / monthsCovered;
        publishingFrequency = postsPerMonth >= 8 ? 'Frequent (8+ posts/month)'
          : postsPerMonth >= 4 ? 'Regular (4-7 posts/month)'
          : postsPerMonth >= 1 ? 'Occasional (1-3 posts/month)'
          : 'Infrequent (<1 post/month)';
      }

      blogPerformance = {
        totalPosts: posts.length,
        postsInPeriod,
        avgViews: avgViews > 0 ? avgViews : null,
        publishingFrequency,
      };
    } catch { /* CMS blog API unavailable */ }

    // ── Page Performance ─────────────────────────────────────────────────
    let pagePerformance: z.infer<typeof ContentCmsDimension>['pagePerformance'] = null;

    apiCalls++;
    try {
      const pageResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/cms/v3/pages/site-pages?limit=100&sort=-updated' }),
      );
      const pageData = await (pageResp as Response).json() as any;
      const pages = pageData.results || [];

      const pageStats = pages
        .filter((p: any) => p.views && p.views > 0)
        .map((p: any) => ({ title: p.htmlTitle || p.name || 'Untitled', views: p.views || 0 }))
        .sort((a: any, b: any) => b.views - a.views);

      const totalViews = pageStats.reduce((s: number, p: any) => s + p.views, 0);

      pagePerformance = {
        totalPages: pages.length,
        avgPageViews: pageStats.length > 0 ? Math.round(totalViews / pageStats.length) : null,
        topPages: pageStats.slice(0, 5),
      };
    } catch { /* page data unavailable */ }

    // ── SEO Indicators ───────────────────────────────────────────────────
    let pagesWithoutMetaDescription: number | null = null;
    let pagesWithoutTitle: number | null = null;
    let duplicateTitles: number | null = null;

    apiCalls++;
    try {
      const seoResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: '/cms/v3/pages/site-pages?limit=250' }),
      );
      const seoData = await (seoResp as Response).json() as any;
      const allPages = seoData.results || [];

      pagesWithoutMetaDescription = allPages.filter((p: any) => !p.metaDescription).length;
      pagesWithoutTitle = allPages.filter((p: any) => !p.htmlTitle).length;

      // Check for duplicate titles
      const titleCounts = new Map<string, number>();
      for (const page of allPages) {
        const title = page.htmlTitle?.toLowerCase().trim();
        if (title) titleCounts.set(title, (titleCounts.get(title) || 0) + 1);
      }
      duplicateTitles = [...titleCounts.values()].filter((c) => c > 1).length;
    } catch { /* SEO data unavailable */ }

    const seoVerdict = pagesWithoutMetaDescription === null
      ? 'Unable to access CMS data for SEO analysis'
      : pagesWithoutMetaDescription === 0 && pagesWithoutTitle === 0 && (duplicateTitles || 0) === 0
        ? 'Good: all pages have titles and meta descriptions'
        : `Issues found: ${pagesWithoutMetaDescription || 0} pages missing meta descriptions, ${pagesWithoutTitle || 0} missing titles, ${duplicateTitles || 0} duplicate titles`;

    // ── Score ────────────────────────────────────────────────────────────
    let score = 100;
    if (blogPerformance && blogPerformance.publishingFrequency.includes('Infrequent')) score -= 15;
    if (pagesWithoutMetaDescription && pagesWithoutMetaDescription > 5) score -= 15;
    if (pagesWithoutTitle && pagesWithoutTitle > 0) score -= 10;
    if (duplicateTitles && duplicateTitles > 0) score -= 10;
    if (!blogPerformance && !pagePerformance) score -= 30; // No content at all
    score = Math.max(0, Math.min(100, score));

    return {
      data: {
        score,
        blogPerformance,
        pagePerformance,
        seoIndicators: {
          pagesWithoutMetaDescription,
          pagesWithoutTitle,
          duplicateTitles,
          verdict: seoVerdict,
        },
      },
      apiCalls,
    };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // OVERALL HEALTH SCORE & EXECUTIVE SUMMARY
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private computeOverallScore(
    result: Partial<Out>,
    activeDimensions: string[],
  ): NonNullable<Out['overallHealthScore']> {
    const dimensionScores: z.infer<typeof DimensionScorecard>[] = [];
    let weightedSum = 0;
    let totalWeight = 0;

    const dimensionMap: Record<string, { data: { score: number } | null; label: string }> = {
      crmHealth:         { data: result.crmHealth,         label: 'CRM Health' },
      dataQuality:       { data: result.dataQuality,       label: 'Data Quality' },
      salesPerformance:  { data: result.salesPerformance,  label: 'Sales Performance' },
      marketingHealth:   { data: result.marketingHealth,    label: 'Marketing Health' },
      automationAudit:   { data: result.automationAudit,   label: 'Automation' },
      integrationHealth: { data: result.integrationHealth, label: 'Integrations' },
      securityCompliance: { data: result.securityCompliance, label: 'Security & Compliance' },
      scoringLifecycle:  { data: result.scoringLifecycle,  label: 'Scoring & Lifecycle' },
      contentCms:        { data: result.contentCms,        label: 'Content & CMS' },
    };

    for (const dim of activeDimensions) {
      const entry = dimensionMap[dim];
      if (!entry) continue;

      const weight = DIMENSION_WEIGHTS[dim] || 5;
      const score = entry.data?.score ?? 0;

      weightedSum += score * weight;
      totalWeight += weight;

      const grade = this.scoreToGrade(score);
      const summary = this.generateDimensionSummary(dim, score, result);
      const topIssues = this.getDimensionTopIssues(dim, result);

      dimensionScores.push({
        dimension: entry.label,
        score,
        grade,
        summary,
        topIssues,
      });
    }

    const overallScore = totalWeight > 0 ? Math.round(weightedSum / totalWeight) : 0;

    return {
      score: overallScore,
      grade: this.scoreToGrade(overallScore),
      dimensionScores: dimensionScores.sort((a, b) => a.score - b.score),
    };
  }

  private scoreToGrade(score: number): 'A+' | 'A' | 'A-' | 'B+' | 'B' | 'B-' | 'C+' | 'C' | 'C-' | 'D' | 'F' {
    if (score >= 97) return 'A+';
    if (score >= 93) return 'A';
    if (score >= 90) return 'A-';
    if (score >= 87) return 'B+';
    if (score >= 83) return 'B';
    if (score >= 80) return 'B-';
    if (score >= 77) return 'C+';
    if (score >= 73) return 'C';
    if (score >= 70) return 'C-';
    if (score >= 60) return 'D';
    return 'F';
  }

  private generateDimensionSummary(dim: string, score: number, result: Partial<Out>): string {
    const grade = this.scoreToGrade(score);

    switch (dim) {
      case 'crmHealth': {
        const data = result.crmHealth;
        if (!data) return `CRM Health: ${grade} (${score}/100)`;
        return `CRM Health: ${grade} — ${data.customPropertySprawl.totalCustom} custom properties, ${data.customPropertySprawl.unusedCount} unused, ${data.customPropertySprawl.sprawlRisk} sprawl risk`;
      }
      case 'dataQuality': {
        const data = result.dataQuality;
        if (!data) return `Data Quality: ${grade} (${score}/100)`;
        return `Data Quality: ${grade} — ${data.completeness.overall}% completeness, ~${data.duplicateEstimate.estimatedRate}% duplicate rate, ${data.invalidData.malformedEmails} malformed emails`;
      }
      case 'salesPerformance': {
        const data = result.salesPerformance;
        if (!data) return `Sales Performance: ${grade} (${score}/100)`;
        return `Sales: ${grade} — ${data.winLoss.winRate}% win rate (benchmark: ${data.winLoss.winRateBenchmark}%), ${data.pipeline.dealRot.count} rotting deals worth $${data.pipeline.dealRot.totalValue.toLocaleString()}`;
      }
      case 'marketingHealth': {
        const data = result.marketingHealth;
        if (!data) return `Marketing Health: ${grade} (${score}/100)`;
        return `Marketing: ${grade} — ${data.emailDeliverability.bounceRate}% bounce rate, ${data.listHygiene.staleLists} stale lists, ${data.formPerformance.avgConversionRate}% avg form conversion`;
      }
      case 'automationAudit': {
        const data = result.automationAudit;
        if (!data) return `Automation: ${grade} (${score}/100)`;
        return `Automation: ${grade} — ${data.overview.activeWorkflows}/${data.overview.totalWorkflows} active, ${data.errorProne.length} error-prone workflows`;
      }
      case 'securityCompliance': {
        const data = result.securityCompliance;
        if (!data) return `Security: ${grade} (${score}/100)`;
        return `Security: ${grade} — ${data.userAudit.inactiveUsers} inactive users, ${data.userAudit.superAdminCount} super admins, ${data.userAudit.overPermissionedRisk} permission risk`;
      }
      case 'scoringLifecycle': {
        const data = result.scoringLifecycle;
        if (!data) return `Lifecycle: ${grade} (${score}/100)`;
        return `Lifecycle: ${grade} — ${data.mqlToSqlConversion.rate}% MQL-to-SQL (benchmark: ${data.mqlToSqlConversion.benchmark}%)`;
      }
      default:
        return `${dim}: ${grade} (${score}/100)`;
    }
  }

  private getDimensionTopIssues(dim: string, result: Partial<Out>): string[] {
    const issues: string[] = [];

    switch (dim) {
      case 'crmHealth':
        if (result.crmHealth) {
          if (result.crmHealth.customPropertySprawl.sprawlRisk !== 'low')
            issues.push(`Property sprawl: ${result.crmHealth.customPropertySprawl.totalCustom} custom properties`);
          for (const opt of result.crmHealth.schemaOptimizations.slice(0, 2))
            issues.push(opt.suggestion.slice(0, 120));
        }
        break;
      case 'dataQuality':
        if (result.dataQuality) {
          if (result.dataQuality.completeness.overall < 70)
            issues.push(`Low completeness: ${result.dataQuality.completeness.overall}%`);
          if (result.dataQuality.duplicateEstimate.estimatedRate > 5)
            issues.push(`High duplicate rate: ~${result.dataQuality.duplicateEstimate.estimatedRate}%`);
          if (result.dataQuality.invalidData.malformedEmails > 0)
            issues.push(`${result.dataQuality.invalidData.malformedEmails} malformed emails`);
          if (result.dataQuality.freshness.staleRecords.older > 0)
            issues.push(`${result.dataQuality.freshness.staleRecords.older} records older than 1 year without updates`);
        }
        break;
      case 'salesPerformance':
        if (result.salesPerformance) {
          if (result.salesPerformance.winLoss.winRate < BENCHMARKS.sales.winRate)
            issues.push(`Win rate ${result.salesPerformance.winLoss.winRate}% below ${BENCHMARKS.sales.winRate}% benchmark`);
          if (result.salesPerformance.pipeline.dealRot.count > 0)
            issues.push(`${result.salesPerformance.pipeline.dealRot.count} deals rotting in pipeline`);
          if (result.salesPerformance.pipeline.stageSkipDetection.length > 0)
            issues.push(`${result.salesPerformance.pipeline.stageSkipDetection.length} deals skipped pipeline stages`);
        }
        break;
      case 'marketingHealth':
        if (result.marketingHealth) {
          if (result.marketingHealth.emailDeliverability.bounceRate > BENCHMARKS.marketing.emailBounceRate)
            issues.push(`Bounce rate ${result.marketingHealth.emailDeliverability.bounceRate}% above benchmark`);
          if (result.marketingHealth.listHygiene.staleLists > 0)
            issues.push(`${result.marketingHealth.listHygiene.staleLists} stale lists need cleanup`);
        }
        break;
      case 'automationAudit':
        if (result.automationAudit) {
          if (result.automationAudit.errorProne.length > 0)
            issues.push(`${result.automationAudit.errorProne.length} workflows with errors`);
          if (result.automationAudit.enrollmentAnomalies.length > 0)
            issues.push(`${result.automationAudit.enrollmentAnomalies.length} enrollment anomalies detected`);
        }
        break;
      case 'securityCompliance':
        if (result.securityCompliance) {
          if (result.securityCompliance.userAudit.inactiveUsers > 0)
            issues.push(`${result.securityCompliance.userAudit.inactiveUsers} inactive users`);
          if (result.securityCompliance.userAudit.overPermissionedRisk !== 'low')
            issues.push('Over-permissioned user accounts detected');
        }
        break;
      case 'scoringLifecycle':
        if (result.scoringLifecycle?.biggestFunnelLeak)
          issues.push(`${result.scoringLifecycle.biggestFunnelLeak.dropoffRate}% drop-off from ${result.scoringLifecycle.biggestFunnelLeak.fromStage} to ${result.scoringLifecycle.biggestFunnelLeak.toStage}`);
        break;
      case 'contentCms':
        if (result.contentCms) {
          if (result.contentCms.seoIndicators.pagesWithoutMetaDescription)
            issues.push(`${result.contentCms.seoIndicators.pagesWithoutMetaDescription} pages missing meta descriptions`);
        }
        break;
    }

    return issues.slice(0, 3);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // EXECUTIVE SUMMARY
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private generateExecutiveSummary(result: Partial<Out>): string {
    if (!result.overallHealthScore) return 'Audit completed but no dimensions were scored.';

    const { score, grade, dimensionScores } = result.overallHealthScore;
    const weakest = dimensionScores[0]; // Already sorted ascending
    const strongest = dimensionScores[dimensionScores.length - 1];

    const lines: string[] = [];
    lines.push(`PORTAL HEALTH AUDIT — Overall Score: ${score}/100 (${grade})`);
    lines.push('');

    if (score >= 85) {
      lines.push('This portal is in good health. Focus on maintaining current practices and addressing the minor issues identified below.');
    } else if (score >= 70) {
      lines.push('This portal has a solid foundation but several areas need attention. Prioritize the remediation roadmap to improve performance.');
    } else if (score >= 50) {
      lines.push('This portal has significant issues across multiple dimensions. Immediate action is recommended on critical items.');
    } else {
      lines.push('This portal requires urgent attention. Multiple critical issues are impacting business operations and data integrity.');
    }

    lines.push('');
    if (strongest) lines.push(`Strongest area: ${strongest.dimension} (${strongest.score}/100, ${strongest.grade})`);
    if (weakest && weakest !== strongest) lines.push(`Weakest area: ${weakest.dimension} (${weakest.score}/100, ${weakest.grade})`);

    lines.push('');
    lines.push('DIMENSION SCORES:');
    for (const ds of dimensionScores) {
      lines.push(`  ${ds.grade.padEnd(3)} ${ds.dimension}: ${ds.summary}`);
    }

    return lines.join('\n');
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // REMEDIATION ROADMAP
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private generateRemediationRoadmap(
    result: Partial<Out>,
    _activeDimensions: string[],
  ): z.infer<typeof RemediationItem>[] {
    const items: z.infer<typeof RemediationItem>[] = [];
    let priority = 0;

    // ── Data Quality Remediations ────────────────────────────────────────
    if (result.dataQuality) {
      const dq = result.dataQuality;

      if (dq.completeness.overall < 60) {
        items.push({
          dimension: 'Data Quality', severity: 'critical', category: 'strategic',
          finding: `Data completeness is only ${dq.completeness.overall}% — below the ${BENCHMARKS.dataQuality.completenessTarget}% target`,
          recommendation: 'Require key fields on forms, enrich existing records via data providers, add validation workflows',
          estimatedImpact: 'Every 10% improvement in completeness improves lead scoring accuracy by ~15% and campaign targeting by ~20%',
          estimatedEffort: 'weeks', priority: ++priority,
        });
      } else if (dq.completeness.overall < BENCHMARKS.dataQuality.completenessTarget) {
        items.push({
          dimension: 'Data Quality', severity: 'high', category: 'maintenance',
          finding: `Data completeness is ${dq.completeness.overall}% — below the ${BENCHMARKS.dataQuality.completenessTarget}% target`,
          recommendation: 'Identify the lowest-populated high-weight fields and create enrichment workflows',
          estimatedImpact: 'Improved completeness enables better segmentation and personalization',
          estimatedEffort: 'days', priority: ++priority,
        });
      }

      if (dq.duplicateEstimate.estimatedRate > BENCHMARKS.dataQuality.duplicateRateAcceptable) {
        items.push({
          dimension: 'Data Quality', severity: 'high', category: 'maintenance',
          finding: `Estimated duplicate rate of ${dq.duplicateEstimate.estimatedRate}% exceeds ${BENCHMARKS.dataQuality.duplicateRateAcceptable}% acceptable threshold`,
          recommendation: 'Run the dedup_data_quality skill to identify and merge duplicates. Set up duplicate prevention rules.',
          estimatedImpact: 'Eliminating duplicates improves reporting accuracy and prevents rep confusion',
          estimatedEffort: 'hours', priority: ++priority,
        });
      }

      if (dq.invalidData.malformedEmails > 5) {
        items.push({
          dimension: 'Data Quality', severity: 'medium', category: 'quick_win',
          finding: `${dq.invalidData.malformedEmails} contacts have malformed email addresses`,
          recommendation: 'Add email format validation to all forms. Clean existing records via bulk update.',
          estimatedImpact: 'Reduces bounce rate and improves deliverability',
          estimatedEffort: 'minutes', priority: ++priority,
        });
      }

      if (dq.consistency.phoneFormatIssues > 10) {
        items.push({
          dimension: 'Data Quality', severity: 'low', category: 'maintenance',
          finding: `${dq.consistency.phoneFormatIssues} phone numbers have format issues`,
          recommendation: 'Standardize phone format via a workflow using HubSpot operations hub or a third-party tool',
          estimatedImpact: 'Consistent phone formats improve calling workflow efficiency',
          estimatedEffort: 'hours', priority: ++priority,
        });
      }
    }

    // ── Sales Performance Remediations ───────────────────────────────────
    if (result.salesPerformance) {
      const sp = result.salesPerformance;

      if (sp.winLoss.winRate < BENCHMARKS.sales.winRate) {
        items.push({
          dimension: 'Sales Performance', severity: 'critical', category: 'strategic',
          finding: `Win rate is ${sp.winLoss.winRate}% — below the ${BENCHMARKS.sales.winRate}% benchmark`,
          recommendation: 'Audit lost deal reasons, review sales methodology, implement deal qualification frameworks (MEDDIC/BANT)',
          estimatedImpact: `Each 1% improvement in win rate at current volume adds ~$${Math.round(sp.winLoss.avgDealSize * sp.winLoss.totalLost * 0.01).toLocaleString()} in potential revenue`,
          estimatedEffort: 'weeks', priority: ++priority,
        });
      }

      if (sp.pipeline.dealRot.count > 5) {
        items.push({
          dimension: 'Sales Performance', severity: 'high', category: 'quick_win',
          finding: `${sp.pipeline.dealRot.count} deals worth $${sp.pipeline.dealRot.totalValue.toLocaleString()} are rotting (>${sp.pipeline.dealRot.threshold} days without progress)`,
          recommendation: 'Set up automated stale deal alerts. Require weekly pipeline hygiene reviews. Close or re-engage rotting deals.',
          estimatedImpact: 'Clean pipeline improves forecast accuracy by 30-40%',
          estimatedEffort: 'hours', priority: ++priority,
        });
      }

      if (sp.pipeline.stageSkipDetection.length > 3) {
        items.push({
          dimension: 'Sales Performance', severity: 'medium', category: 'investigation',
          finding: `${sp.pipeline.stageSkipDetection.length} deals skipped pipeline stages — sales process may not match actual workflow`,
          recommendation: 'Review pipeline stages with sales leadership. Either enforce stage requirements or simplify the pipeline.',
          estimatedImpact: 'Accurate stage tracking enables reliable forecasting and identifies coaching opportunities',
          estimatedEffort: 'days', priority: ++priority,
        });
      }

      if (sp.repDistribution.giniCoefficient > 0.6) {
        items.push({
          dimension: 'Sales Performance', severity: 'medium', category: 'strategic',
          finding: `Revenue is highly concentrated (Gini: ${sp.repDistribution.giniCoefficient.toFixed(2)}) — key-person risk`,
          recommendation: 'Invest in sales enablement, territory rebalancing, and mentorship programs',
          estimatedImpact: 'Distributing revenue across more reps reduces churn risk and improves scalability',
          estimatedEffort: 'weeks', priority: ++priority,
        });
      }

      if (sp.periodComparison && sp.periodComparison.revenueChange < -15) {
        items.push({
          dimension: 'Sales Performance', severity: 'critical', category: 'investigation',
          finding: `Revenue declined ${Math.abs(sp.periodComparison.revenueChange)}% vs previous period`,
          recommendation: 'Investigate pipeline coverage, lead quality, competitive landscape, and rep capacity',
          estimatedImpact: 'Revenue trend reversal requires immediate executive attention',
          estimatedEffort: 'days', priority: ++priority,
        });
      }
    }

    // ── Marketing Health Remediations ────────────────────────────────────
    if (result.marketingHealth) {
      const mh = result.marketingHealth;

      if (mh.emailDeliverability.bounceRate > BENCHMARKS.marketing.emailBounceRate) {
        items.push({
          dimension: 'Marketing Health', severity: mh.emailDeliverability.bounceRate > 5 ? 'critical' : 'high',
          category: 'quick_win',
          finding: `Email bounce rate is ${mh.emailDeliverability.bounceRate}% (benchmark: ${BENCHMARKS.marketing.emailBounceRate}%)`,
          recommendation: 'Clean bounced contacts, verify email addresses before import, implement real-time email validation on forms',
          estimatedImpact: 'High bounce rates risk domain blacklisting which can tank all email deliverability',
          estimatedEffort: 'hours', priority: ++priority,
        });
      }

      if (mh.listHygiene.staleLists > 5) {
        items.push({
          dimension: 'Marketing Health', severity: 'low', category: 'quick_win',
          finding: `${mh.listHygiene.staleLists} lists have not been used in 90+ days`,
          recommendation: 'Archive or delete stale lists to reduce clutter and confusion',
          estimatedImpact: 'Cleaner list management improves team productivity and reduces accidental sends',
          estimatedEffort: 'minutes', priority: ++priority,
        });
      }

      if (mh.workflowEfficiency.errorRate > BENCHMARKS.automation.workflowErrorRateMax) {
        items.push({
          dimension: 'Marketing Health', severity: 'high', category: 'maintenance',
          finding: `Workflow error rate is ${mh.workflowEfficiency.errorRate}% (threshold: ${BENCHMARKS.automation.workflowErrorRateMax}%)`,
          recommendation: 'Audit error-prone workflows, fix data dependency issues, add error handling actions',
          estimatedImpact: 'Workflow errors mean missed automations — leads may not get nurtured or routed',
          estimatedEffort: 'hours', priority: ++priority,
        });
      }
    }

    // ── CRM Health Remediations ──────────────────────────────────────────
    if (result.crmHealth) {
      const crm = result.crmHealth;

      if (crm.customPropertySprawl.sprawlRisk === 'critical' || crm.customPropertySprawl.sprawlRisk === 'high') {
        items.push({
          dimension: 'CRM Health', severity: crm.customPropertySprawl.sprawlRisk === 'critical' ? 'critical' : 'high',
          category: 'strategic',
          finding: `${crm.customPropertySprawl.totalCustom} custom properties with ${crm.customPropertySprawl.unusedCount} unused — ${crm.customPropertySprawl.sprawlRisk} sprawl risk`,
          recommendation: 'Conduct a property audit: archive unused properties, consolidate duplicates, establish a property governance policy',
          estimatedImpact: 'Reducing property sprawl improves form load times, simplifies reporting, and reduces maintenance burden',
          estimatedEffort: 'days', priority: ++priority,
        });
      }
    }

    // ── Security & Compliance Remediations ───────────────────────────────
    if (result.securityCompliance) {
      const sec = result.securityCompliance;

      if (sec.userAudit.inactiveUsers > 3) {
        items.push({
          dimension: 'Security & Compliance', severity: 'high', category: 'quick_win',
          finding: `${sec.userAudit.inactiveUsers} inactive user accounts still exist`,
          recommendation: 'Deactivate inactive accounts. Implement quarterly access reviews.',
          estimatedImpact: 'Reduces security attack surface and licensing costs',
          estimatedEffort: 'minutes', priority: ++priority,
        });
      }

      if (sec.userAudit.overPermissionedRisk !== 'low') {
        items.push({
          dimension: 'Security & Compliance', severity: 'medium', category: 'maintenance',
          finding: `${sec.userAudit.superAdminCount} super admin accounts detected (${sec.userAudit.overPermissionedRisk} risk)`,
          recommendation: 'Apply least-privilege principle. Limit super admins to 2-3 trusted users.',
          estimatedImpact: 'Reduces risk of accidental or malicious data changes',
          estimatedEffort: 'hours', priority: ++priority,
        });
      }
    }

    // ── Scoring & Lifecycle Remediations ─────────────────────────────────
    if (result.scoringLifecycle) {
      const sl = result.scoringLifecycle;

      if (sl.mqlToSqlConversion.rate < sl.mqlToSqlConversion.benchmark && sl.lifecycleDistribution.length > 0) {
        items.push({
          dimension: 'Scoring & Lifecycle', severity: 'high', category: 'strategic',
          finding: `MQL-to-SQL conversion rate is ${sl.mqlToSqlConversion.rate}% (benchmark: ${sl.mqlToSqlConversion.benchmark}%)`,
          recommendation: 'Review lead scoring model with sales leadership. Align MQL criteria with actual sales acceptance patterns.',
          estimatedImpact: 'Better MQL quality reduces sales time waste and improves marketing ROI',
          estimatedEffort: 'days', priority: ++priority,
        });
      }

      if (sl.biggestFunnelLeak && sl.biggestFunnelLeak.dropoffRate > 70) {
        items.push({
          dimension: 'Scoring & Lifecycle', severity: 'high', category: 'investigation',
          finding: `${sl.biggestFunnelLeak.dropoffRate}% drop-off between ${sl.biggestFunnelLeak.fromStage} and ${sl.biggestFunnelLeak.toStage}`,
          recommendation: 'Investigate this funnel leak: add nurture content, sales touchpoints, or automation at this transition point',
          estimatedImpact: 'Fixing the biggest funnel leak yields the highest ROI improvement across the entire revenue engine',
          estimatedEffort: 'days', priority: ++priority,
        });
      }
    }

    // ── Content & CMS Remediations ───────────────────────────────────────
    if (result.contentCms) {
      const cms = result.contentCms;

      if (cms.seoIndicators.pagesWithoutMetaDescription && cms.seoIndicators.pagesWithoutMetaDescription > 5) {
        items.push({
          dimension: 'Content & CMS', severity: 'medium', category: 'quick_win',
          finding: `${cms.seoIndicators.pagesWithoutMetaDescription} pages are missing meta descriptions`,
          recommendation: 'Add unique meta descriptions to all pages — this is low-hanging SEO fruit',
          estimatedImpact: 'Meta descriptions improve click-through rates from search results by 5-10%',
          estimatedEffort: 'hours', priority: ++priority,
        });
      }
    }

    // ── Automation Remediations ──────────────────────────────────────────
    if (result.automationAudit) {
      const auto = result.automationAudit;

      if (auto.overview.inactiveWorkflows > auto.overview.activeWorkflows) {
        items.push({
          dimension: 'Automation', severity: 'low', category: 'maintenance',
          finding: `More inactive (${auto.overview.inactiveWorkflows}) than active (${auto.overview.activeWorkflows}) workflows — clutter`,
          recommendation: 'Archive or delete workflows that are no longer needed to reduce confusion',
          estimatedImpact: 'Cleaner workflow list improves operational visibility and reduces accidental re-activation risk',
          estimatedEffort: 'minutes', priority: ++priority,
        });
      }
    }

    // Sort: critical first, then by category (quick_win first), then by priority
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
    const categoryOrder = { quick_win: 0, maintenance: 1, investigation: 2, strategic: 3 };

    items.sort((a, b) => {
      const sevDiff = severityOrder[a.severity] - severityOrder[b.severity];
      if (sevDiff !== 0) return sevDiff;
      return categoryOrder[a.category] - categoryOrder[b.category];
    });

    // Re-number priorities after sort
    items.forEach((item, idx) => { item.priority = idx + 1; });

    return items;
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // UTILITY METHODS
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Build a graceful error result for a single dimension so the audit continues. */
  private buildDimensionError(dim: string, error: unknown): any {
    const msg = error instanceof Error ? error.message : String(error);
    // Return a minimal score-0 object so the dimension is not null but indicates failure
    return { score: 0, _error: `${dim} audit failed: ${msg}` };
  }

  /** Enrich a HubSpot API error with additional context for debugging. */
  private enrichApiError(error: unknown, context: string): EnrichedApiError {
    if (error instanceof Error) {
      const hubspotError = error as any;
      return {
        endpoint: hubspotError.config?.url || hubspotError.request?.path || 'unknown',
        statusCode: hubspotError.response?.status || hubspotError.code || null,
        message: hubspotError.body?.message || hubspotError.message || String(error),
        correlationId: hubspotError.body?.correlationId || hubspotError.response?.headers?.['x-hubspot-correlation-id'] || null,
        retryable: [429, 500, 502, 503, 504].includes(hubspotError.response?.status),
        context,
      };
    }
    return {
      endpoint: 'unknown', statusCode: null, message: String(error),
      correlationId: null, retryable: false, context,
    };
  }

  /**
   * Compute the Gini coefficient for a set of values.
   * Returns 0 (perfect equality) to 1 (perfect inequality).
   */
  private computeGiniCoefficient(values: number[]): number {
    if (values.length <= 1) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const n = sorted.length;
    const mean = sorted.reduce((a, b) => a + b, 0) / n;
    if (mean === 0) return 0;

    let numerator = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        numerator += Math.abs(sorted[i] - sorted[j]);
      }
    }
    return Math.round((numerator / (2 * n * n * mean)) * 100) / 100;
  }
}

export default new PortalHealthAuditSkill();
