import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

// ─── Constants ──────────────────────────────────────────────────────────────

/** Minimum closed-won deals needed for statistically meaningful analysis. */
const MIN_DEALS_FOR_ANALYSIS = 30;

/** Minimum deals in a segment before we trust the win-rate calculation. */
const MIN_SEGMENT_SAMPLE_SIZE = 10;

/** Minimum months of deal history needed for trend analysis. */
const MIN_MONTHS_HISTORY = 6;

/** HubSpot search API page size limit. */
const HUBSPOT_SEARCH_LIMIT = 100;

/** Maximum number of search API pages we'll paginate through. */
const MAX_SEARCH_PAGES = 50;

/** HubSpot burst rate limit: 100 requests per 10 seconds. */
const HUBSPOT_BURST_LIMIT = 100;

/** Properties required on deals for core analysis. */
const REQUIRED_DEAL_PROPERTIES: readonly string[] = [
  'dealname', 'amount', 'closedate', 'createdate', 'dealstage',
  'pipeline', 'hs_object_id',
] as const;

/** Properties we strongly recommend for full analysis depth. */
const RECOMMENDED_DEAL_PROPERTIES: readonly string[] = [
  'hs_analytics_source', 'hs_analytics_source_data_1', 'hs_analytics_source_data_2',
  'deal_currency_code', 'hs_deal_stage_probability', 'hs_is_closed_won',
  'hs_closed_amount', 'hs_mrr', 'hs_arr', 'hs_acv', 'hs_tcv',
  'hs_is_closed', 'num_associated_contacts', 'num_notes',
  'hs_lastmodifieddate', 'hubspot_owner_id',
] as const;

/** Properties we try to fetch on associated companies. */
const COMPANY_PROPERTIES: readonly string[] = [
  'name', 'industry', 'numberofemployees', 'annualrevenue', 'country',
  'city', 'state', 'hs_analytics_source', 'lifecyclestage',
  'hs_num_child_companies', 'type', 'founded_year',
] as const;

/** Known HubSpot analytics source values mapped to channel categories. */
const SOURCE_TO_CHANNEL: Readonly<Record<string, string>> = {
  ORGANIC_SEARCH: 'organic',
  PAID_SEARCH: 'paid',
  PAID_SOCIAL: 'paid',
  SOCIAL_MEDIA: 'organic',
  EMAIL_MARKETING: 'email',
  REFERRALS: 'referral',
  DIRECT_TRAFFIC: 'direct',
  OTHER_CAMPAIGNS: 'paid',
  OFFLINE: 'events',
  PARTNER: 'partner',
  OUTBOUND: 'outbound',
};

/** Company size buckets based on employee count. */
const SIZE_BUCKETS = [
  { label: 'startup', min: 1, max: 50 },
  { label: 'smb', min: 51, max: 200 },
  { label: 'mid_market', min: 201, max: 1000 },
  { label: 'enterprise', min: 1001, max: Infinity },
] as const;

/** Competitive loss reason keywords to detect in closed-lost notes. */
const COMPETITOR_SIGNAL_WORDS: readonly string[] = [
  'competitor', 'competing', 'alternative', 'went with', 'chose',
  'selected', 'switched to', 'preferred', 'lost to', 'beat by',
  'pricing', 'cheaper', 'feature gap', 'missing feature',
] as const;

/** Pipeline stage categories for velocity analysis. */
const STAGE_CATEGORIES = ['discovery', 'qualification', 'proposal', 'negotiation', 'closed'] as const;

// ─── Schemas ────────────────────────────────────────────────────────────────

const DateRangeSchema = z.object({
  startDate: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be ISO date format YYYY-MM-DD')
    .describe('Analysis start date (ISO format)'),
  endDate: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be ISO date format YYYY-MM-DD')
    .describe('Analysis end date (ISO format)'),
});

const Input = z.object({
  dateRange: DateRangeSchema.describe('Date range for deal analysis'),
  pipelineId: z.string().optional().describe('Specific pipeline ID to analyze (default: all pipelines)'),
  excludePipelineIds: z.array(z.string()).optional().describe('Pipeline IDs to exclude from analysis'),
  targetSegments: z.array(z.object({
    name: z.string().describe('Segment label (e.g., "Mid-Market SaaS")'),
    industries: z.array(z.string()).optional().describe('Industry filter values'),
    minEmployees: z.number().optional().describe('Minimum employee count'),
    maxEmployees: z.number().optional().describe('Maximum employee count'),
    countries: z.array(z.string()).optional().describe('Country filter values'),
  })).optional().describe('Custom segments to analyze in addition to auto-detected clusters'),
  fiscalYearStartMonth: z.number().int().min(1).max(12).default(1)
    .describe('Fiscal year start month (1=Jan, 4=Apr for Q1-Apr fiscal years)'),
  includeOpenPipeline: z.boolean().default(true)
    .describe('Include open pipeline in velocity and forecast analysis'),
  competitorDomains: z.array(z.string()).optional()
    .describe('Known competitor names/domains to search for in deal notes'),
  revenueTargetQuarterly: z.number().optional()
    .describe('Quarterly revenue target for gap analysis'),
  dryRun: z.boolean().default(false)
    .describe('Assess data availability and preview planned analyses without running them'),
});
type In = z.infer<typeof Input>;

// ─── Output schemas ─────────────────────────────────────────────────────────

const DataQualityReportSchema = z.object({
  totalDeals: z.number(),
  closedWonDeals: z.number(),
  closedLostDeals: z.number(),
  openDeals: z.number(),
  dateRangeCoverage: z.object({
    requestedStart: z.string(),
    requestedEnd: z.string(),
    actualEarliestDeal: z.string().optional(),
    actualLatestDeal: z.string().optional(),
    monthsCovered: z.number(),
  }),
  propertyCompleteness: z.array(z.object({
    property: z.string(),
    populatedPct: z.number(),
    required: z.boolean(),
    impact: z.string(),
  })),
  qualityIssues: z.array(z.string()),
  analysisConfidence: z.enum(['high', 'medium', 'low', 'insufficient']),
});

const ChannelScoreSchema = z.object({
  channel: z.string(),
  dealCount: z.number(),
  wonCount: z.number(),
  winRate: z.number(),
  avgDealSize: z.number(),
  medianDealSize: z.number(),
  totalRevenue: z.number(),
  avgCycleTimeDays: z.number(),
  medianCycleTimeDays: z.number(),
  cacProxy: z.number().optional().describe('Estimated CAC if marketing spend data available'),
  efficiencyScore: z.number().min(0).max(100).describe('Composite score: volume x winRate x dealSize / cycleTime'),
  trend: z.enum(['improving', 'stable', 'declining']).describe('3-month trend direction'),
  sampleSizeWarning: z.boolean(),
});

const SegmentAnalysisSchema = z.object({
  segment: z.string(),
  dealCount: z.number(),
  wonCount: z.number(),
  winRate: z.number(),
  avgDealSize: z.number(),
  totalRevenue: z.number(),
  avgCycleTimeDays: z.number(),
  expansionRate: z.number().optional().describe('Pct of accounts with multiple closed-won deals'),
  topChannels: z.array(z.string()),
  sampleSizeWarning: z.boolean(),
  fitScore: z.number().min(0).max(100).describe('Composite best-fit score'),
});

const PipelineStageSchema = z.object({
  stageName: z.string(),
  stageId: z.string(),
  dealsInStage: z.number(),
  valueInStage: z.number(),
  avgTimeInStageDays: z.number(),
  conversionRateToNext: z.number(),
  isBottleneck: z.boolean(),
  bottleneckReason: z.string().optional(),
});

const PipelineHealthSchema = z.object({
  pipelineName: z.string(),
  pipelineId: z.string(),
  totalOpenValue: z.number(),
  weightedPipelineValue: z.number(),
  avgDealAge: z.number(),
  stages: z.array(PipelineStageSchema),
  velocityMetrics: z.object({
    avgCycleTimeDays: z.number(),
    medianCycleTimeDays: z.number(),
    pipelineCoverageRatio: z.number().optional().describe('Pipeline value / quarterly target'),
    forecastedCloseThisQuarter: z.number(),
  }),
  staleDealCount: z.number(),
  staleDealValue: z.number(),
});

const CompetitiveInsightSchema = z.object({
  totalClosedLost: z.number(),
  lossReasonsBreakdown: z.array(z.object({
    reason: z.string(),
    count: z.number(),
    pctOfLosses: z.number(),
    avgDealSize: z.number(),
  })),
  competitorMentions: z.array(z.object({
    competitor: z.string(),
    mentionCount: z.number(),
    avgDealSizeLost: z.number(),
    segmentsAffected: z.array(z.string()),
  })),
  winLossPatterns: z.array(z.string()),
});

const RecommendationSchema = z.object({
  id: z.string(),
  category: z.enum([
    'channel_investment', 'segment_focus', 'pipeline_optimization',
    'gtm_motion', 'competitive_response', 'data_quality',
  ]),
  title: z.string(),
  description: z.string(),
  priority: z.enum(['critical', 'high', 'medium', 'low']),
  effort: z.enum(['low', 'medium', 'high']),
  expectedImpact: z.string(),
  impactScore: z.number().min(0).max(100),
  dataEvidence: z.string(),
});

const DryRunReportSchema = z.object({
  dataAvailability: z.object({
    dealsFound: z.number(),
    closedWonFound: z.number(),
    closedLostFound: z.number(),
    openDealsFound: z.number(),
    dateRangeValid: z.boolean(),
    dateRangeIssues: z.array(z.string()),
    propertyAvailability: z.array(z.object({
      property: z.string(),
      available: z.boolean(),
      populatedPct: z.number(),
    })),
    sufficientForAnalysis: z.boolean(),
    insufficiencyReasons: z.array(z.string()),
  }),
  plannedAnalyses: z.array(z.object({
    analysis: z.string(),
    feasible: z.boolean(),
    reason: z.string(),
  })),
  estimatedApiCalls: z.number(),
  estimatedExecutionSeconds: z.number(),
});

const Output = z.object({
  strategyId: z.string(),
  generatedAt: z.string(),
  dryRun: z.boolean(),
  dryRunReport: DryRunReportSchema.optional(),
  executiveSummary: z.string().optional(),
  dataQuality: DataQualityReportSchema.optional(),
  revenueAnalysis: z.object({
    totalClosedWonRevenue: z.number(),
    avgDealSize: z.number(),
    medianDealSize: z.number(),
    dealSizeDistribution: z.array(z.object({ bucket: z.string(), count: z.number(), revenue: z.number() })),
    revenueByMonth: z.array(z.object({ month: z.string(), revenue: z.number(), dealCount: z.number() })),
    growthRateMoM: z.number().optional(),
    ltvEstimate: z.number().optional(),
    paybackMonths: z.number().optional(),
    seasonalityDetected: z.boolean(),
    seasonalityPattern: z.string().optional(),
  }).optional(),
  channelScorecard: z.array(ChannelScoreSchema).optional(),
  segmentAnalysis: z.array(SegmentAnalysisSchema).optional(),
  pipelineHealth: z.array(PipelineHealthSchema).optional(),
  competitiveIntelligence: CompetitiveInsightSchema.optional(),
  recommendations: z.array(RecommendationSchema).optional(),
});
type Out = z.infer<typeof Output>;

// ─── Helpers ────────────────────────────────────────────────────────────────

type Warning = string;

interface DealRecord {
  id: string;
  amount: number;
  closeDate: string;
  createDate: string;
  stage: string;
  pipeline: string;
  source: string;
  sourceChannel: string;
  isClosed: boolean;
  isWon: boolean;
  cycleTimeDays: number;
  companyIndustry?: string;
  companySize?: string;
  companyCountry?: string;
  companyName?: string;
  mrr?: number;
  arr?: number;
  ownerNotes?: string;
  closedLostReason?: string;
}

/** Parse a date string and return epoch ms, or NaN. */
function parseDate(val: string | undefined | null): number {
  if (!val) return NaN;
  return new Date(val).getTime();
}

/** Compute the number of days between two epoch-ms timestamps. */
function daysBetween(startMs: number, endMs: number): number {
  return Math.max(0, Math.round((endMs - startMs) / (1000 * 60 * 60 * 24)));
}

/** Compute median of a number array. Returns 0 for empty arrays. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Classify employee count into a size bucket label. */
function classifyCompanySize(employees: number | undefined): string {
  if (!employees || employees <= 0) return 'unknown';
  for (const bucket of SIZE_BUCKETS) {
    if (employees >= bucket.min && employees <= bucket.max) return bucket.label;
  }
  return 'unknown';
}

/** Map HubSpot analytics source to a normalized channel label. */
function normalizeChannel(source: string | undefined): string {
  if (!source) return 'unknown';
  return SOURCE_TO_CHANNEL[source.toUpperCase()] ?? 'other';
}

/** Generate a deal-size distribution from amounts. */
function buildDealSizeDistribution(amounts: number[]): Array<{ bucket: string; count: number; revenue: number }> {
  const buckets: Array<{ label: string; min: number; max: number }> = [
    { label: '$0-$5K', min: 0, max: 5000 },
    { label: '$5K-$25K', min: 5000, max: 25000 },
    { label: '$25K-$100K', min: 25000, max: 100000 },
    { label: '$100K-$500K', min: 100000, max: 500000 },
    { label: '$500K+', min: 500000, max: Infinity },
  ];
  return buckets.map((b) => {
    const inBucket = amounts.filter((a) => a >= b.min && a < b.max);
    return { bucket: b.label, count: inBucket.length, revenue: inBucket.reduce((s, v) => s + v, 0) };
  });
}

/** Detect seasonality via coefficient of variation on monthly revenue. */
function detectSeasonality(monthlyRevenue: number[]): { detected: boolean; pattern?: string } {
  if (monthlyRevenue.length < 6) return { detected: false };
  const mean = monthlyRevenue.reduce((s, v) => s + v, 0) / monthlyRevenue.length;
  if (mean === 0) return { detected: false };
  const variance = monthlyRevenue.reduce((s, v) => s + (v - mean) ** 2, 0) / monthlyRevenue.length;
  const cv = Math.sqrt(variance) / mean;
  if (cv < 0.3) return { detected: false };

  // Find peak and trough months
  const maxIdx = monthlyRevenue.indexOf(Math.max(...monthlyRevenue));
  const minIdx = monthlyRevenue.indexOf(Math.min(...monthlyRevenue));
  return {
    detected: true,
    pattern: `Revenue varies ${Math.round(cv * 100)}% around mean. Peak in month index ${maxIdx}, trough in month index ${minIdx}. Account for seasonality when setting targets.`,
  };
}

/** Compute month-over-month growth rate from at least 2 months of revenue data. */
function computeMoMGrowth(monthlyRevenue: number[]): number | undefined {
  if (monthlyRevenue.length < 2) return undefined;
  // Use last 3 months vs prior 3 months if available, otherwise last 2 vs prior 2
  const windowSize = Math.min(3, Math.floor(monthlyRevenue.length / 2));
  const recent = monthlyRevenue.slice(-windowSize);
  const prior = monthlyRevenue.slice(-windowSize * 2, -windowSize);
  if (prior.length === 0) return undefined;
  const recentAvg = recent.reduce((s, v) => s + v, 0) / recent.length;
  const priorAvg = prior.reduce((s, v) => s + v, 0) / prior.length;
  if (priorAvg === 0) return undefined;
  return Math.round(((recentAvg - priorAvg) / priorAvg) * 10000) / 100;
}

/** Compute a composite channel efficiency score (0-100). */
function channelEfficiencyScore(
  winRate: number, avgDealSize: number, avgCycleTime: number,
  dealCount: number, maxDealSize: number, maxCycleTime: number,
): number {
  const normalizedWinRate = winRate * 100;
  const normalizedDealSize = maxDealSize > 0 ? (avgDealSize / maxDealSize) * 100 : 0;
  const normalizedSpeed = maxCycleTime > 0 ? ((maxCycleTime - avgCycleTime) / maxCycleTime) * 100 : 50;
  const volumeBonus = Math.min(dealCount / 20, 1) * 10; // Up to 10 bonus pts for volume
  const raw = (normalizedWinRate * 0.35) + (normalizedDealSize * 0.25) +
              (normalizedSpeed * 0.25) + volumeBonus + 5; // +5 baseline
  return Math.max(0, Math.min(100, Math.round(raw)));
}

/** Compute segment fit score (0-100). */
function segmentFitScore(
  winRate: number, avgDealSize: number, avgCycleTime: number,
  expansionRate: number, dealCount: number,
  maxDealSize: number, maxCycleTime: number,
): number {
  const normalizedWinRate = winRate * 100;
  const normalizedDealSize = maxDealSize > 0 ? (avgDealSize / maxDealSize) * 100 : 0;
  const normalizedSpeed = maxCycleTime > 0 ? ((maxCycleTime - avgCycleTime) / maxCycleTime) * 100 : 50;
  const normalizedExpansion = expansionRate * 100;
  const volumeConfidence = Math.min(dealCount / MIN_SEGMENT_SAMPLE_SIZE, 1);
  const raw = ((normalizedWinRate * 0.30) + (normalizedDealSize * 0.20) +
              (normalizedSpeed * 0.15) + (normalizedExpansion * 0.20) + 5) * volumeConfidence;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

/** Search for competitor mentions in a body of text. */
function findCompetitorMentions(text: string, competitors: string[]): string[] {
  const lower = text.toLowerCase();
  const found: string[] = [];
  for (const comp of competitors) {
    if (lower.includes(comp.toLowerCase())) found.push(comp);
  }
  return found;
}

/** Detect generic competitive signals in text. */
function detectCompetitiveSignals(text: string): boolean {
  const lower = text.toLowerCase();
  return COMPETITOR_SIGNAL_WORDS.some((w) => lower.includes(w));
}

/** Enrich a HubSpot API error with context. */
function enrichApiError(error: unknown, context: string): string {
  const base = error instanceof Error ? error.message : String(error);
  const statusMatch = base.match(/status(?:\s+code)?[:\s]+(\d{3})/i);
  const status = statusMatch ? parseInt(statusMatch[1], 10) : null;

  if (status === 429) {
    return `Rate limited during ${context}. HubSpot allows ${HUBSPOT_BURST_LIMIT} requests per 10 seconds. ` +
           `The analysis fetches significant data — consider narrowing the date range or running during off-peak hours.`;
  }
  if (status === 401 || status === 403) {
    return `Authorization failed during ${context}. Verify that the API key/token has scopes: ` +
           `crm.objects.deals.read, crm.objects.companies.read, crm.objects.contacts.read. Original: ${base}`;
  }
  if (status === 400) {
    return `Bad request during ${context}. This may indicate a property name mismatch or unsupported filter operator. Original: ${base}`;
  }
  return `Error during ${context}: ${base}`;
}

// ─── Core analysis functions ────────────────────────────────────────────────

/** Validate date range input: ISO format, reasonable span, chronological order. */
function validateDateRange(
  startDate: string, endDate: string, fiscalYearStartMonth: number,
): { valid: boolean; issues: string[]; startMs: number; endMs: number; monthsSpan: number } {
  const issues: string[] = [];
  const startMs = parseDate(startDate);
  const endMs = parseDate(endDate);

  if (isNaN(startMs)) issues.push(`startDate "${startDate}" is not a valid date`);
  if (isNaN(endMs)) issues.push(`endDate "${endDate}" is not a valid date`);
  if (!isNaN(startMs) && !isNaN(endMs) && startMs >= endMs) {
    issues.push('startDate must be before endDate');
  }

  const now = Date.now();
  if (!isNaN(endMs) && endMs > now + 86400000) {
    issues.push('endDate is in the future — only historical deal data can be analyzed');
  }

  const monthsSpan = !isNaN(startMs) && !isNaN(endMs)
    ? Math.round(daysBetween(startMs, endMs) / 30.44)
    : 0;

  if (monthsSpan > 60) {
    issues.push(`Date range spans ~${monthsSpan} months (${Math.round(monthsSpan / 12)} years). Consider narrowing to 12-24 months for actionable recency-weighted insights.`);
  }

  if (monthsSpan < MIN_MONTHS_HISTORY && monthsSpan > 0) {
    issues.push(`Date range covers only ~${monthsSpan} months. At least ${MIN_MONTHS_HISTORY} months recommended for trend analysis, seasonality detection, and statistical confidence.`);
  }

  // Fiscal year alignment check
  if (fiscalYearStartMonth !== 1) {
    const startMonth = new Date(startMs).getMonth() + 1;
    if (startMonth !== fiscalYearStartMonth) {
      issues.push(
        `Fiscal year starts in month ${fiscalYearStartMonth}, but analysis starts in month ${startMonth}. ` +
        `For fiscal-aligned reporting, consider adjusting startDate to align with fiscal quarter boundaries.`
      );
    }
  }

  return { valid: issues.length === 0, issues, startMs, endMs, monthsSpan };
}

/** Assess property completeness on a sample of deal records. */
function assessPropertyCompleteness(
  deals: Array<Record<string, string | null | undefined>>,
  properties: readonly string[],
  requiredSet: ReadonlySet<string>,
): Array<{ property: string; populatedPct: number; required: boolean; impact: string }> {
  const total = deals.length;
  if (total === 0) return properties.map((p) => ({
    property: p, populatedPct: 0, required: requiredSet.has(p),
    impact: requiredSet.has(p) ? 'Blocks core analysis' : 'Limits analysis depth',
  }));

  return properties.map((prop) => {
    const populated = deals.filter((d) => d[prop] != null && d[prop] !== '').length;
    const pct = Math.round((populated / total) * 100);
    const required = requiredSet.has(prop);
    let impact = 'Minimal';
    if (required && pct < 80) impact = 'Blocks core analysis — too few deals have this property';
    else if (required && pct < 95) impact = 'May skew results — some deals missing this required property';
    else if (!required && pct < 50) impact = 'Limits analysis depth for this dimension';
    else if (!required && pct >= 50) impact = 'Good coverage — enriches analysis';
    return { property: prop, populatedPct: pct, required, impact };
  });
}

/** Determine overall analysis confidence level based on data quality signals. */
function determineConfidence(
  closedWonCount: number, monthsCovered: number,
  amountCompleteness: number, sourceCompleteness: number,
): 'high' | 'medium' | 'low' | 'insufficient' {
  if (closedWonCount < MIN_DEALS_FOR_ANALYSIS) return 'insufficient';
  if (closedWonCount < 50 || monthsCovered < MIN_MONTHS_HISTORY || amountCompleteness < 80) return 'low';
  if (closedWonCount < 100 || monthsCovered < 12 || sourceCompleteness < 60) return 'medium';
  return 'high';
}

// ─── Skill ──────────────────────────────────────────────────────────────────

class GtmStrategySkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'gtm_strategy',
    description:
      'Analyze HubSpot CRM data to generate a data-driven Go-To-Market strategy. ' +
      'Examines closed-won/lost deals to build channel scorecards, market segmentation, ' +
      'pipeline velocity analysis, competitive intelligence, and prioritized recommendations. ' +
      'Thinks like an experienced revenue operations leader. ' +
      'Use dryRun=true to assess data availability before running the full analysis.',
    hub: 'strategy',
    requiredScopes: [
      'crm.objects.deals.read',
      'crm.objects.companies.read',
      'crm.objects.contacts.read',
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
    const strategyId = `gtm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    // ── Date range validation ──────────────────────────────────────────────
    const dateValidation = validateDateRange(
      input.dateRange.startDate, input.dateRange.endDate, input.fiscalYearStartMonth,
    );
    if (!dateValidation.valid && dateValidation.issues.some((i) =>
      i.includes('not a valid date') || i.includes('must be before') || i.includes('in the future')
    )) {
      return this.fail(
        'INVALID_DATE_RANGE',
        `Date range validation failed: ${dateValidation.issues.join('; ')}`,
        false, start, reqs,
      );
    }

    try {
      // ── Phase 1: Fetch deal data ────────────────────────────────────────
      const allProperties = [
        ...REQUIRED_DEAL_PROPERTIES,
        ...RECOMMENDED_DEAL_PROPERTIES,
        'closed_lost_reason', 'notes_last_updated',
      ];

      const dealFilterGroups: Array<{ filters: Array<{ propertyName: string; operator: string; value: string }> }> = [{
        filters: [
          { propertyName: 'closedate', operator: 'GTE', value: input.dateRange.startDate },
          { propertyName: 'closedate', operator: 'LTE', value: input.dateRange.endDate },
        ],
      }];
      if (input.pipelineId) {
        dealFilterGroups[0].filters.push({
          propertyName: 'pipeline', operator: 'EQ', value: input.pipelineId,
        });
      }

      // Paginate through all matching deals
      const rawDeals: Array<Record<string, string | null | undefined>> = [];
      let hasMore = true;
      let after = '0';

      while (hasMore && rawDeals.length < MAX_SEARCH_PAGES * HUBSPOT_SEARCH_LIMIT) {
        reqs++;
        const searchResult = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.deals.searchApi.doSearch({
            filterGroups: dealFilterGroups,
            properties: allProperties,
            limit: HUBSPOT_SEARCH_LIMIT,
            after,
            sorts: [{ propertyName: 'closedate', direction: 'DESCENDING' } as never],
          }),
        );

        for (const deal of searchResult.results) {
          const props: Record<string, string | null | undefined> = { hs_object_id: deal.id };
          for (const [key, val] of Object.entries(deal.properties)) {
            props[key] = val;
          }
          rawDeals.push(props);
        }

        const paging = (searchResult as unknown as { paging?: { next?: { after: string } } }).paging;
        if (paging?.next?.after) {
          after = paging.next.after;
        } else {
          hasMore = false;
        }
      }

      // Exclude pipelines if specified
      const filteredDeals = input.excludePipelineIds?.length
        ? rawDeals.filter((d) => !input.excludePipelineIds!.includes(d.pipeline ?? ''))
        : rawDeals;

      // ── Phase 1b: Fetch associated companies in batch ───────────────────
      const dealIds = filteredDeals.map((d) => d.hs_object_id).filter(Boolean) as string[];
      const companyDataByDealId = new Map<string, Record<string, string | null | undefined>>();

      // Batch fetch company associations (groups of 100)
      for (let i = 0; i < dealIds.length; i += HUBSPOT_SEARCH_LIMIT) {
        const batch = dealIds.slice(i, i + HUBSPOT_SEARCH_LIMIT);
        try {
          reqs++;
          const batchResult = await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.apiRequest({
              method: 'POST',
              path: '/crm/v3/associations/deals/companies/batch/read',
              body: { inputs: batch.map((id) => ({ id })) },
            }),
          );
          const batchData = (await (batchResult as Response).json()) as {
            results: Array<{ from: { id: string }; to: Array<{ id: string }> }>;
          };

          // Collect unique company IDs
          const companyIds = new Set<string>();
          const dealToCompanyMap = new Map<string, string>();
          for (const assoc of batchData.results ?? []) {
            if (assoc.to?.[0]?.id) {
              companyIds.add(assoc.to[0].id);
              dealToCompanyMap.set(assoc.from.id, assoc.to[0].id);
            }
          }

          // Fetch company properties in batch
          if (companyIds.size > 0) {
            const companyIdArr = Array.from(companyIds);
            for (let c = 0; c < companyIdArr.length; c += HUBSPOT_SEARCH_LIMIT) {
              const compBatch = companyIdArr.slice(c, c + HUBSPOT_SEARCH_LIMIT);
              try {
                reqs++;
                const compResult = await ctx.rateLimiter.add(() =>
                  ctx.hubspotClient.apiRequest({
                    method: 'POST',
                    path: '/crm/v3/objects/companies/batch/read',
                    body: {
                      inputs: compBatch.map((id) => ({ id })),
                      properties: [...COMPANY_PROPERTIES],
                    },
                  }),
                );
                const compData = (await (compResult as Response).json()) as {
                  results: Array<{ id: string; properties: Record<string, string | null> }>;
                };
                const companyPropMap = new Map<string, Record<string, string | null>>();
                for (const comp of compData.results ?? []) {
                  companyPropMap.set(comp.id, comp.properties);
                }
                // Map back to deal IDs
                for (const [dId, cId] of dealToCompanyMap) {
                  const props = companyPropMap.get(cId);
                  if (props) companyDataByDealId.set(dId, props);
                }
              } catch {
                // Non-critical: company enrichment failure degrades segment analysis but doesn't block
              }
            }
          }
        } catch {
          // Non-critical: association fetch failure
        }
      }

      // ── Phase 2: Normalize deal records ─────────────────────────────────
      const deals: DealRecord[] = [];
      for (const raw of filteredDeals) {
        const amount = parseFloat(raw.amount ?? '0') || 0;
        const closeDateMs = parseDate(raw.closedate);
        const createDateMs = parseDate(raw.createdate);
        const isClosedWon = raw.hs_is_closed_won === 'true';
        const isClosed = raw.hs_is_closed === 'true' || isClosedWon || (raw.dealstage ?? '').toLowerCase().includes('closed');
        const cycleTimeDays = (!isNaN(closeDateMs) && !isNaN(createDateMs))
          ? daysBetween(createDateMs, closeDateMs) : 0;

        const companyProps = companyDataByDealId.get(raw.hs_object_id ?? '');
        const employees = parseInt(companyProps?.numberofemployees ?? '0', 10);

        deals.push({
          id: raw.hs_object_id ?? '',
          amount,
          closeDate: raw.closedate ?? '',
          createDate: raw.createdate ?? '',
          stage: raw.dealstage ?? '',
          pipeline: raw.pipeline ?? '',
          source: raw.hs_analytics_source ?? '',
          sourceChannel: normalizeChannel(raw.hs_analytics_source),
          isClosed,
          isWon: isClosedWon,
          cycleTimeDays,
          companyIndustry: companyProps?.industry ?? undefined,
          companySize: classifyCompanySize(employees || undefined),
          companyCountry: companyProps?.country ?? undefined,
          companyName: companyProps?.name ?? undefined,
          mrr: parseFloat(raw.hs_mrr ?? '') || undefined,
          arr: parseFloat(raw.hs_arr ?? '') || undefined,
          closedLostReason: raw.closed_lost_reason ?? undefined,
        });
      }

      const closedWon = deals.filter((d) => d.isWon);
      const closedLost = deals.filter((d) => d.isClosed && !d.isWon);
      const openDeals = deals.filter((d) => !d.isClosed);

      // ── Phase 3: Data quality assessment ────────────────────────────────
      const requiredPropSet = new Set(REQUIRED_DEAL_PROPERTIES);
      const allAnalyzedProps = [...REQUIRED_DEAL_PROPERTIES, ...RECOMMENDED_DEAL_PROPERTIES];
      const propertyCompleteness = assessPropertyCompleteness(filteredDeals, allAnalyzedProps, requiredPropSet);

      const amountPct = propertyCompleteness.find((p) => p.property === 'amount')?.populatedPct ?? 0;
      const sourcePct = propertyCompleteness.find((p) => p.property === 'hs_analytics_source')?.populatedPct ?? 0;
      const closeDatePct = propertyCompleteness.find((p) => p.property === 'closedate')?.populatedPct ?? 0;

      const closeDates = deals.map((d) => parseDate(d.closeDate)).filter((d) => !isNaN(d)).sort((a, b) => a - b);
      const actualEarliestDeal = closeDates.length > 0 ? new Date(closeDates[0]).toISOString().slice(0, 10) : undefined;
      const actualLatestDeal = closeDates.length > 0 ? new Date(closeDates[closeDates.length - 1]).toISOString().slice(0, 10) : undefined;
      const monthsCovered = closeDates.length >= 2
        ? Math.round(daysBetween(closeDates[0], closeDates[closeDates.length - 1]) / 30.44)
        : 0;

      const qualityIssues: string[] = [...dateValidation.issues];
      if (amountPct < 80) qualityIssues.push(`Only ${amountPct}% of deals have amount populated — revenue analysis will be incomplete`);
      if (sourcePct < 50) qualityIssues.push(`Only ${sourcePct}% of deals have analytics source — channel analysis will be limited. Consider enriching source data.`);
      if (closeDatePct < 90) qualityIssues.push(`Only ${closeDatePct}% of deals have close date — timeline analysis affected`);
      if (closedWon.length < MIN_DEALS_FOR_ANALYSIS) {
        qualityIssues.push(`Only ${closedWon.length} closed-won deals found (minimum ${MIN_DEALS_FOR_ANALYSIS} recommended). Increase date range or check pipeline filters.`);
      }

      const confidence = determineConfidence(closedWon.length, monthsCovered, amountPct, sourcePct);

      const dataQuality: z.infer<typeof DataQualityReportSchema> = {
        totalDeals: deals.length,
        closedWonDeals: closedWon.length,
        closedLostDeals: closedLost.length,
        openDeals: openDeals.length,
        dateRangeCoverage: {
          requestedStart: input.dateRange.startDate,
          requestedEnd: input.dateRange.endDate,
          actualEarliestDeal,
          actualLatestDeal,
          monthsCovered,
        },
        propertyCompleteness,
        qualityIssues,
        analysisConfidence: confidence,
      };

      // ── Dry run: return data assessment only ────────────────────────────
      if (input.dryRun) {
        const plannedAnalyses = [
          {
            analysis: 'Revenue analysis (deal size, trends, LTV, seasonality)',
            feasible: closedWon.length >= MIN_DEALS_FOR_ANALYSIS && amountPct >= 60,
            reason: closedWon.length < MIN_DEALS_FOR_ANALYSIS
              ? `Need ${MIN_DEALS_FOR_ANALYSIS}+ closed-won deals (found ${closedWon.length})`
              : amountPct < 60
                ? `Amount property only ${amountPct}% populated`
                : `${closedWon.length} closed-won deals with ${amountPct}% amount coverage`,
          },
          {
            analysis: 'Channel performance scorecard',
            feasible: closedWon.length >= MIN_DEALS_FOR_ANALYSIS && sourcePct >= 30,
            reason: sourcePct < 30
              ? `Analytics source only ${sourcePct}% populated — insufficient for channel attribution`
              : `${sourcePct}% source coverage across ${closedWon.length} closed-won deals`,
          },
          {
            analysis: 'Market segmentation (industry, size, geography)',
            feasible: companyDataByDealId.size > 0,
            reason: companyDataByDealId.size === 0
              ? 'No company associations found — cannot segment by firmographic data'
              : `${companyDataByDealId.size} deals with company data available`,
          },
          {
            analysis: 'Pipeline velocity and health',
            feasible: openDeals.length > 0 || closedWon.length >= 10,
            reason: openDeals.length === 0 && closedWon.length < 10
              ? 'No open deals and insufficient closed deals for velocity calculation'
              : `${openDeals.length} open deals, ${closedWon.length} closed-won for benchmarking`,
          },
          {
            analysis: 'Competitive intelligence (loss reasons, competitor mentions)',
            feasible: closedLost.length >= 5,
            reason: closedLost.length < 5
              ? `Only ${closedLost.length} closed-lost deals — need 5+ for pattern detection`
              : `${closedLost.length} closed-lost deals to analyze`,
          },
        ];

        const estimatedApiCalls = reqs + Math.ceil(deals.length / 50) + 5;

        return this.success({
          strategyId,
          generatedAt: new Date().toISOString(),
          dryRun: true,
          dryRunReport: {
            dataAvailability: {
              dealsFound: deals.length,
              closedWonFound: closedWon.length,
              closedLostFound: closedLost.length,
              openDealsFound: openDeals.length,
              dateRangeValid: dateValidation.valid || dateValidation.issues.every(
                (i) => !i.includes('not a valid') && !i.includes('must be before'),
              ),
              dateRangeIssues: dateValidation.issues,
              propertyAvailability: propertyCompleteness.map((p) => ({
                property: p.property, available: p.populatedPct > 0, populatedPct: p.populatedPct,
              })),
              sufficientForAnalysis: confidence !== 'insufficient',
              insufficiencyReasons: confidence === 'insufficient' ? qualityIssues : [],
            },
            plannedAnalyses,
            estimatedApiCalls,
            estimatedExecutionSeconds: Math.ceil(estimatedApiCalls * 0.15),
          },
        }, start, reqs);
      }

      // ── Gate: Insufficient data ────────────────────────────────────────
      if (confidence === 'insufficient') {
        return this.fail(
          'INSUFFICIENT_DATA',
          `Cannot generate reliable GTM strategy: ${qualityIssues.join('; ')}. ` +
          `Use dryRun=true to assess data availability before running the full analysis.`,
          false, start, reqs,
        );
      }

      // ── Phase 4: Revenue analysis ──────────────────────────────────────
      const wonAmounts = closedWon.map((d) => d.amount).filter((a) => a > 0);
      const totalRevenue = wonAmounts.reduce((s, v) => s + v, 0);
      const avgDealSize = wonAmounts.length > 0 ? Math.round(totalRevenue / wonAmounts.length) : 0;
      const medianDealSize = Math.round(median(wonAmounts));
      const dealSizeDistribution = buildDealSizeDistribution(wonAmounts);

      // Revenue by month
      const revenueByMonthMap = new Map<string, { revenue: number; dealCount: number }>();
      for (const deal of closedWon) {
        if (!deal.closeDate) continue;
        const monthKey = deal.closeDate.slice(0, 7); // YYYY-MM
        const existing = revenueByMonthMap.get(monthKey) ?? { revenue: 0, dealCount: 0 };
        existing.revenue += deal.amount;
        existing.dealCount++;
        revenueByMonthMap.set(monthKey, existing);
      }
      const revenueByMonth = Array.from(revenueByMonthMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, data]) => ({ month, revenue: Math.round(data.revenue), dealCount: data.dealCount }));

      const monthlyRevenueValues = revenueByMonth.map((m) => m.revenue);
      const growthRateMoM = computeMoMGrowth(monthlyRevenueValues);
      const seasonality = detectSeasonality(monthlyRevenueValues);

      // LTV estimate from MRR/ARR data
      const mrrValues = closedWon.filter((d) => d.mrr && d.mrr > 0).map((d) => d.mrr!);
      const avgMrr = mrrValues.length > 0 ? mrrValues.reduce((s, v) => s + v, 0) / mrrValues.length : undefined;
      const ltvEstimate = avgMrr ? Math.round(avgMrr * 36) : undefined; // 3-year LTV assumption
      const paybackMonths = avgMrr && avgDealSize > 0 ? Math.round(avgDealSize / avgMrr) : undefined;

      const revenueAnalysis = {
        totalClosedWonRevenue: Math.round(totalRevenue),
        avgDealSize,
        medianDealSize,
        dealSizeDistribution,
        revenueByMonth,
        growthRateMoM,
        ltvEstimate,
        paybackMonths,
        seasonalityDetected: seasonality.detected,
        seasonalityPattern: seasonality.pattern,
      };

      // ── Phase 5: Channel performance scorecard ─────────────────────────
      const channelMap = new Map<string, DealRecord[]>();
      for (const deal of deals.filter((d) => d.isClosed)) {
        const ch = deal.sourceChannel;
        if (!channelMap.has(ch)) channelMap.set(ch, []);
        channelMap.get(ch)!.push(deal);
      }

      // For efficiency scoring normalization
      const allChannelAvgSizes: number[] = [];
      const allChannelCycleTimes: number[] = [];
      for (const [, channelDeals] of channelMap) {
        const won = channelDeals.filter((d) => d.isWon);
        if (won.length > 0) {
          allChannelAvgSizes.push(won.reduce((s, d) => s + d.amount, 0) / won.length);
          allChannelCycleTimes.push(won.reduce((s, d) => s + d.cycleTimeDays, 0) / won.length);
        }
      }
      const maxChannelDealSize = Math.max(...allChannelAvgSizes, 1);
      const maxChannelCycleTime = Math.max(...allChannelCycleTimes, 1);

      // Compute 3-month trend (compare last 3 months win rate to prior 3 months)
      const threeMonthsAgoMs = Date.now() - (90 * 24 * 60 * 60 * 1000);
      const sixMonthsAgoMs = Date.now() - (180 * 24 * 60 * 60 * 1000);

      const channelScorecard: z.infer<typeof ChannelScoreSchema>[] = [];
      for (const [channel, channelDeals] of channelMap) {
        const won = channelDeals.filter((d) => d.isWon);
        const winRate = channelDeals.length > 0 ? won.length / channelDeals.length : 0;
        const amounts = won.map((d) => d.amount).filter((a) => a > 0);
        const avgSize = amounts.length > 0 ? Math.round(amounts.reduce((s, v) => s + v, 0) / amounts.length) : 0;
        const medSize = Math.round(median(amounts));
        const chRevenue = Math.round(amounts.reduce((s, v) => s + v, 0));
        const cycleTimes = won.map((d) => d.cycleTimeDays).filter((c) => c > 0);
        const avgCycle = cycleTimes.length > 0 ? Math.round(cycleTimes.reduce((s, v) => s + v, 0) / cycleTimes.length) : 0;
        const medCycle = Math.round(median(cycleTimes));

        // Trend: compare recent vs prior window
        const recentWon = won.filter((d) => parseDate(d.closeDate) >= threeMonthsAgoMs);
        const priorWon = won.filter((d) => {
          const cd = parseDate(d.closeDate);
          return cd >= sixMonthsAgoMs && cd < threeMonthsAgoMs;
        });
        const recentDeals = channelDeals.filter((d) => parseDate(d.closeDate) >= threeMonthsAgoMs);
        const priorDeals = channelDeals.filter((d) => {
          const cd = parseDate(d.closeDate);
          return cd >= sixMonthsAgoMs && cd < threeMonthsAgoMs;
        });
        const recentWinRate = recentDeals.length > 0 ? recentWon.length / recentDeals.length : 0;
        const priorWinRate = priorDeals.length > 0 ? priorWon.length / priorDeals.length : 0;
        let trend: 'improving' | 'stable' | 'declining' = 'stable';
        if (recentDeals.length >= 3 && priorDeals.length >= 3) {
          if (recentWinRate > priorWinRate * 1.15) trend = 'improving';
          else if (recentWinRate < priorWinRate * 0.85) trend = 'declining';
        }

        const efficiency = channelEfficiencyScore(
          winRate, avgSize, avgCycle, channelDeals.length, maxChannelDealSize, maxChannelCycleTime,
        );

        channelScorecard.push({
          channel,
          dealCount: channelDeals.length,
          wonCount: won.length,
          winRate: Math.round(winRate * 10000) / 100,
          avgDealSize: avgSize,
          medianDealSize: medSize,
          totalRevenue: chRevenue,
          avgCycleTimeDays: avgCycle,
          medianCycleTimeDays: medCycle,
          efficiencyScore: efficiency,
          trend,
          sampleSizeWarning: channelDeals.length < MIN_SEGMENT_SAMPLE_SIZE,
        });
      }
      channelScorecard.sort((a, b) => b.efficiencyScore - a.efficiencyScore);

      // ── Phase 6: Market segmentation ───────────────────────────────────
      const segmentAnalysis: z.infer<typeof SegmentAnalysisSchema>[] = [];

      // Auto-detect segments by industry
      const industryMap = new Map<string, DealRecord[]>();
      for (const deal of closedWon.concat(closedLost)) {
        const industry = deal.companyIndustry ?? 'unknown';
        if (!industryMap.has(industry)) industryMap.set(industry, []);
        industryMap.get(industry)!.push(deal);
      }

      // Also auto-detect by company size
      const sizeMap = new Map<string, DealRecord[]>();
      for (const deal of closedWon.concat(closedLost)) {
        const size = deal.companySize ?? 'unknown';
        if (!sizeMap.has(size)) sizeMap.set(size, []);
        sizeMap.get(size)!.push(deal);
      }

      // Normalization values for fit scoring
      const allSegmentAvgSizes: number[] = [];
      const allSegmentCycleTimes: number[] = [];
      const computeSegmentStats = (segDeals: DealRecord[]) => {
        const won = segDeals.filter((d) => d.isWon);
        const avgSize = won.length > 0 ? won.reduce((s, d) => s + d.amount, 0) / won.length : 0;
        const avgCycle = won.length > 0 ? won.reduce((s, d) => s + d.cycleTimeDays, 0) / won.length : 0;
        allSegmentAvgSizes.push(avgSize);
        allSegmentCycleTimes.push(avgCycle);
        return { won, avgSize, avgCycle };
      };

      // Pre-compute for normalization
      for (const [, segDeals] of industryMap) computeSegmentStats(segDeals);
      for (const [, segDeals] of sizeMap) computeSegmentStats(segDeals);
      const maxSegDealSize = Math.max(...allSegmentAvgSizes, 1);
      const maxSegCycleTime = Math.max(...allSegmentCycleTimes, 1);

      // Build segments: by industry
      for (const [industry, segDeals] of industryMap) {
        if (industry === 'unknown' && segDeals.length < 5) continue;
        const won = segDeals.filter((d) => d.isWon);
        const winRate = segDeals.length > 0 ? won.length / segDeals.length : 0;
        const amounts = won.map((d) => d.amount).filter((a) => a > 0);
        const avgSize = amounts.length > 0 ? Math.round(amounts.reduce((s, v) => s + v, 0) / amounts.length) : 0;
        const avgCycle = won.length > 0 ? Math.round(won.reduce((s, d) => s + d.cycleTimeDays, 0) / won.length) : 0;

        // Expansion rate: companies with 2+ closed-won deals
        const companyDealCounts = new Map<string, number>();
        for (const deal of won) {
          if (deal.companyName) {
            companyDealCounts.set(deal.companyName, (companyDealCounts.get(deal.companyName) ?? 0) + 1);
          }
        }
        const multiDealCompanies = Array.from(companyDealCounts.values()).filter((c) => c > 1).length;
        const totalCompanies = companyDealCounts.size;
        const expansionRate = totalCompanies > 0 ? multiDealCompanies / totalCompanies : 0;

        // Top channels for this segment
        const channelCounts = new Map<string, number>();
        for (const deal of won) {
          channelCounts.set(deal.sourceChannel, (channelCounts.get(deal.sourceChannel) ?? 0) + 1);
        }
        const topChannels = Array.from(channelCounts.entries())
          .sort(([, a], [, b]) => b - a)
          .slice(0, 3)
          .map(([ch]) => ch);

        const fitScore = segmentFitScore(
          winRate, avgSize, avgCycle, expansionRate, segDeals.length,
          maxSegDealSize, maxSegCycleTime,
        );

        segmentAnalysis.push({
          segment: `Industry: ${industry}`,
          dealCount: segDeals.length,
          wonCount: won.length,
          winRate: Math.round(winRate * 10000) / 100,
          avgDealSize: avgSize,
          totalRevenue: Math.round(amounts.reduce((s, v) => s + v, 0)),
          avgCycleTimeDays: avgCycle,
          expansionRate: Math.round(expansionRate * 10000) / 100,
          topChannels,
          sampleSizeWarning: segDeals.length < MIN_SEGMENT_SAMPLE_SIZE,
          fitScore,
        });
      }

      // Build segments: by company size
      for (const [size, segDeals] of sizeMap) {
        if (size === 'unknown' && segDeals.length < 5) continue;
        const won = segDeals.filter((d) => d.isWon);
        const winRate = segDeals.length > 0 ? won.length / segDeals.length : 0;
        const amounts = won.map((d) => d.amount).filter((a) => a > 0);
        const avgSize = amounts.length > 0 ? Math.round(amounts.reduce((s, v) => s + v, 0) / amounts.length) : 0;
        const avgCycle = won.length > 0 ? Math.round(won.reduce((s, d) => s + d.cycleTimeDays, 0) / won.length) : 0;

        const companyDealCounts = new Map<string, number>();
        for (const deal of won) {
          if (deal.companyName) {
            companyDealCounts.set(deal.companyName, (companyDealCounts.get(deal.companyName) ?? 0) + 1);
          }
        }
        const multiDealCompanies = Array.from(companyDealCounts.values()).filter((c) => c > 1).length;
        const totalCompanies = companyDealCounts.size;
        const expansionRate = totalCompanies > 0 ? multiDealCompanies / totalCompanies : 0;

        const channelCounts = new Map<string, number>();
        for (const deal of won) {
          channelCounts.set(deal.sourceChannel, (channelCounts.get(deal.sourceChannel) ?? 0) + 1);
        }
        const topChannels = Array.from(channelCounts.entries())
          .sort(([, a], [, b]) => b - a)
          .slice(0, 3)
          .map(([ch]) => ch);

        const fitScore = segmentFitScore(
          winRate, avgSize, avgCycle, expansionRate, segDeals.length,
          maxSegDealSize, maxSegCycleTime,
        );

        segmentAnalysis.push({
          segment: `Size: ${size}`,
          dealCount: segDeals.length,
          wonCount: won.length,
          winRate: Math.round(winRate * 10000) / 100,
          avgDealSize: avgSize,
          totalRevenue: Math.round(amounts.reduce((s, v) => s + v, 0)),
          avgCycleTimeDays: avgCycle,
          expansionRate: Math.round(expansionRate * 10000) / 100,
          topChannels,
          sampleSizeWarning: segDeals.length < MIN_SEGMENT_SAMPLE_SIZE,
          fitScore,
        });
      }

      // Custom target segments
      if (input.targetSegments) {
        for (const seg of input.targetSegments) {
          const matching = closedWon.concat(closedLost).filter((d) => {
            if (seg.industries?.length && !seg.industries.includes(d.companyIndustry ?? '')) return false;
            if (seg.countries?.length && !seg.countries.includes(d.companyCountry ?? '')) return false;
            // Size filtering would require raw employee counts; use bucket labels as proxy
            if (seg.minEmployees || seg.maxEmployees) {
              const sizeBucket = d.companySize;
              if (sizeBucket === 'unknown') return false;
              const bucketDef = SIZE_BUCKETS.find((b) => b.label === sizeBucket);
              if (!bucketDef) return false;
              if (seg.minEmployees && bucketDef.max < seg.minEmployees) return false;
              if (seg.maxEmployees && bucketDef.min > seg.maxEmployees) return false;
            }
            return true;
          });

          const won = matching.filter((d) => d.isWon);
          const winRate = matching.length > 0 ? won.length / matching.length : 0;
          const amounts = won.map((d) => d.amount).filter((a) => a > 0);
          const avgSize = amounts.length > 0 ? Math.round(amounts.reduce((s, v) => s + v, 0) / amounts.length) : 0;
          const avgCycle = won.length > 0 ? Math.round(won.reduce((s, d) => s + d.cycleTimeDays, 0) / won.length) : 0;

          const companyDealCounts = new Map<string, number>();
          for (const deal of won) {
            if (deal.companyName) companyDealCounts.set(deal.companyName, (companyDealCounts.get(deal.companyName) ?? 0) + 1);
          }
          const multiDealCompanies = Array.from(companyDealCounts.values()).filter((c) => c > 1).length;
          const expansionRate = companyDealCounts.size > 0 ? multiDealCompanies / companyDealCounts.size : 0;

          const channelCounts = new Map<string, number>();
          for (const deal of won) channelCounts.set(deal.sourceChannel, (channelCounts.get(deal.sourceChannel) ?? 0) + 1);
          const topChannels = Array.from(channelCounts.entries()).sort(([, a], [, b]) => b - a).slice(0, 3).map(([ch]) => ch);

          const fitScore = segmentFitScore(winRate, avgSize, avgCycle, expansionRate, matching.length, maxSegDealSize, maxSegCycleTime);

          segmentAnalysis.push({
            segment: `Custom: ${seg.name}`,
            dealCount: matching.length,
            wonCount: won.length,
            winRate: Math.round(winRate * 10000) / 100,
            avgDealSize: avgSize,
            totalRevenue: Math.round(amounts.reduce((s, v) => s + v, 0)),
            avgCycleTimeDays: avgCycle,
            expansionRate: Math.round(expansionRate * 10000) / 100,
            topChannels,
            sampleSizeWarning: matching.length < MIN_SEGMENT_SAMPLE_SIZE,
            fitScore,
          });
        }
      }

      segmentAnalysis.sort((a, b) => b.fitScore - a.fitScore);

      // ── Phase 7: Pipeline velocity and health ──────────────────────────
      const pipelineHealth: z.infer<typeof PipelineHealthSchema>[] = [];

      if (input.includeOpenPipeline) {
        // Group open deals by pipeline
        const pipelineMap = new Map<string, DealRecord[]>();
        for (const deal of openDeals) {
          if (!pipelineMap.has(deal.pipeline)) pipelineMap.set(deal.pipeline, []);
          pipelineMap.get(deal.pipeline)!.push(deal);
        }

        // Also need historical stage timing from closed deals
        const closedByPipeline = new Map<string, DealRecord[]>();
        for (const deal of closedWon) {
          if (!closedByPipeline.has(deal.pipeline)) closedByPipeline.set(deal.pipeline, []);
          closedByPipeline.get(deal.pipeline)!.push(deal);
        }

        // Fetch pipeline stage definitions
        let pipelineStages = new Map<string, Array<{ id: string; label: string; probability: number }>>();
        try {
          reqs++;
          const pipelineResult = await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.crm.pipelines.pipelinesApi.getAll('deals'),
          );
          for (const pl of pipelineResult.results) {
            const stages = pl.stages.map((s) => ({
              id: s.id, label: s.label,
              probability: parseFloat((s as unknown as { metadata?: { probability?: string } }).metadata?.probability ?? '0') / 100,
            }));
            pipelineStages.set(pl.id, stages);
          }
        } catch {
          // Non-critical: will use deal data without stage definitions
        }

        for (const [plId, plDeals] of pipelineMap) {
          const totalValue = Math.round(plDeals.reduce((s, d) => s + d.amount, 0));
          const stages = pipelineStages.get(plId) ?? [];

          // Stage-level analysis
          const stageAnalysis: z.infer<typeof PipelineStageSchema>[] = [];
          const dealsByStage = new Map<string, DealRecord[]>();
          for (const deal of plDeals) {
            if (!dealsByStage.has(deal.stage)) dealsByStage.set(deal.stage, []);
            dealsByStage.get(deal.stage)!.push(deal);
          }

          // Compute weighted pipeline value and stage details
          let weightedValue = 0;
          const now = Date.now();
          const staleDays = 30;
          let staleDealCount = 0;
          let staleDealValue = 0;

          for (const stageDef of stages) {
            const stageDeals = dealsByStage.get(stageDef.id) ?? [];
            const stageValue = Math.round(stageDeals.reduce((s, d) => s + d.amount, 0));
            weightedValue += stageValue * stageDef.probability;

            // Average time in stage (approximated from deal age for open deals)
            const avgTimeInStage = stageDeals.length > 0
              ? Math.round(stageDeals.reduce((s, d) => s + daysBetween(parseDate(d.createDate), now), 0) / stageDeals.length)
              : 0;

            // Historical conversion rate from closed deals
            const historicalDeals = closedByPipeline.get(plId) ?? [];
            const totalInStageHistorically = historicalDeals.length; // Simplified: all closed-won passed through
            const convRate = totalInStageHistorically > 0
              ? Math.min(1, historicalDeals.length / Math.max(totalInStageHistorically, 1))
              : 0;

            // Bottleneck detection: stage has above-average time and below-average conversion
            const isBottleneck = avgTimeInStage > 14 && stageDeals.length > plDeals.length * 0.3;
            const bottleneckReason = isBottleneck
              ? `${stageDeals.length} deals (${Math.round(stageDeals.length / plDeals.length * 100)}% of pipeline) stuck with avg ${avgTimeInStage} days in stage`
              : undefined;

            stageAnalysis.push({
              stageName: stageDef.label,
              stageId: stageDef.id,
              dealsInStage: stageDeals.length,
              valueInStage: stageValue,
              avgTimeInStageDays: avgTimeInStage,
              conversionRateToNext: Math.round(convRate * 10000) / 100,
              isBottleneck,
              bottleneckReason,
            });

            // Track stale deals
            for (const deal of stageDeals) {
              const age = daysBetween(parseDate(deal.createDate), now);
              if (age > staleDays) {
                staleDealCount++;
                staleDealValue += deal.amount;
              }
            }
          }

          // If we have no stage definitions, create a single summary stage
          if (stageAnalysis.length === 0 && plDeals.length > 0) {
            stageAnalysis.push({
              stageName: 'All Stages (definitions unavailable)',
              stageId: 'unknown',
              dealsInStage: plDeals.length,
              valueInStage: totalValue,
              avgTimeInStageDays: Math.round(plDeals.reduce((s, d) => s + daysBetween(parseDate(d.createDate), now), 0) / plDeals.length),
              conversionRateToNext: 0,
              isBottleneck: false,
            });
            weightedValue = totalValue * 0.3; // Conservative 30% weighting
          }

          // Pipeline velocity metrics from closed-won history
          const historicalClosed = closedByPipeline.get(plId) ?? [];
          const cycleTimes = historicalClosed.map((d) => d.cycleTimeDays).filter((c) => c > 0);
          const avgCycleTime = cycleTimes.length > 0 ? Math.round(cycleTimes.reduce((s, v) => s + v, 0) / cycleTimes.length) : 0;
          const medianCycleTime = Math.round(median(cycleTimes));

          // Pipeline coverage: weighted value vs quarterly target
          const pipelineCoverageRatio = input.revenueTargetQuarterly
            ? Math.round((weightedValue / input.revenueTargetQuarterly) * 100) / 100
            : undefined;

          // Forecast: deals expected to close this quarter based on probability weighting
          const quarterEnd = new Date();
          const currentMonth = quarterEnd.getMonth();
          const quarterEndMonth = Math.ceil((currentMonth + 1) / 3) * 3;
          quarterEnd.setMonth(quarterEndMonth, 0);
          const forecastedClose = Math.round(weightedValue * 0.8); // 80% of weighted = conservative forecast

          const pipelineName = stages.length > 0 ? `Pipeline ${plId}` : plId;

          pipelineHealth.push({
            pipelineName,
            pipelineId: plId,
            totalOpenValue: totalValue,
            weightedPipelineValue: Math.round(weightedValue),
            avgDealAge: Math.round(plDeals.reduce((s, d) => s + daysBetween(parseDate(d.createDate), now), 0) / Math.max(plDeals.length, 1)),
            stages: stageAnalysis,
            velocityMetrics: {
              avgCycleTimeDays: avgCycleTime,
              medianCycleTimeDays: medianCycleTime,
              pipelineCoverageRatio,
              forecastedCloseThisQuarter: forecastedClose,
            },
            staleDealCount,
            staleDealValue: Math.round(staleDealValue),
          });
        }
      }

      // ── Phase 8: Competitive intelligence ──────────────────────────────
      const competitiveIntelligence = this.analyzeCompetitiveData(
        closedLost, input.competitorDomains ?? [], deals,
      );

      // ── Phase 9: Generate recommendations ─────────────────────────────
      const recommendations = this.generateRecommendations(
        revenueAnalysis, channelScorecard, segmentAnalysis,
        pipelineHealth, competitiveIntelligence, dataQuality, input,
      );

      // ── Phase 10: Executive summary ───────────────────────────────────
      const topChannel = channelScorecard.length > 0 ? channelScorecard[0] : null;
      const topSegment = segmentAnalysis.length > 0 ? segmentAnalysis[0] : null;
      const criticalRecs = recommendations.filter((r) => r.priority === 'critical');
      const totalPipelineValue = pipelineHealth.reduce((s, p) => s + p.totalOpenValue, 0);

      const executiveSummary = [
        `GTM Strategy Analysis: ${input.dateRange.startDate} to ${input.dateRange.endDate}`,
        `Data confidence: ${confidence.toUpperCase()}. Analyzed ${closedWon.length} closed-won deals ($${Math.round(totalRevenue / 1000)}K revenue) and ${closedLost.length} closed-lost deals.`,
        growthRateMoM !== undefined ? `Revenue trend: ${growthRateMoM > 0 ? '+' : ''}${growthRateMoM}% MoM.` : '',
        topChannel ? `Top channel: "${topChannel.channel}" (${topChannel.winRate}% win rate, $${Math.round(topChannel.avgDealSize / 1000)}K avg deal, efficiency score ${topChannel.efficiencyScore}/100).` : '',
        topSegment ? `Best-fit segment: "${topSegment.segment}" (${topSegment.winRate}% win rate, $${Math.round(topSegment.avgDealSize / 1000)}K avg deal, fit score ${topSegment.fitScore}/100).` : '',
        totalPipelineValue > 0 ? `Open pipeline: $${Math.round(totalPipelineValue / 1000)}K across ${openDeals.length} deals.` : '',
        input.revenueTargetQuarterly && pipelineHealth.length > 0
          ? `Pipeline coverage: ${pipelineHealth[0].velocityMetrics.pipelineCoverageRatio ?? 'N/A'}x quarterly target.`
          : '',
        criticalRecs.length > 0 ? `${criticalRecs.length} critical recommendation(s) require immediate attention.` : '',
        `${recommendations.length} total recommendations generated, ranked by impact score.`,
      ].filter(Boolean).join(' ');

      // ── Audit log ─────────────────────────────────────────────────────
      await ctx.auditLogger.log({
        user: ctx.user,
        action: 'gtm_strategy',
        target: `strategy:${strategyId}`,
        input: {
          dateRange: input.dateRange,
          pipelineId: input.pipelineId,
          dealsAnalyzed: deals.length,
          confidence,
        },
        result: 'success',
      });

      return this.success({
        strategyId,
        generatedAt: new Date().toISOString(),
        dryRun: false,
        executiveSummary,
        dataQuality,
        revenueAnalysis,
        channelScorecard,
        segmentAnalysis,
        pipelineHealth: pipelineHealth.length > 0 ? pipelineHealth : undefined,
        competitiveIntelligence: competitiveIntelligence.totalClosedLost > 0 ? competitiveIntelligence : undefined,
        recommendations,
      }, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const isRateLimit = msg.includes('429') || msg.toLowerCase().includes('rate limit');
      return this.fail(
        isRateLimit ? 'RATE_LIMITED' : 'HUBSPOT_API_ERROR',
        enrichApiError(error, 'GTM strategy analysis'),
        isRateLimit,
        start, reqs,
      );
    }
  }

  // ── Competitive intelligence analysis ───────────────────────────────────

  private analyzeCompetitiveData(
    closedLost: DealRecord[],
    competitorDomains: string[],
    allDeals: DealRecord[],
  ): z.infer<typeof CompetitiveInsightSchema> {
    // Loss reasons breakdown
    const reasonMap = new Map<string, { count: number; amounts: number[] }>();
    for (const deal of closedLost) {
      const reason = deal.closedLostReason || 'No reason specified';
      if (!reasonMap.has(reason)) reasonMap.set(reason, { count: 0, amounts: [] });
      const entry = reasonMap.get(reason)!;
      entry.count++;
      if (deal.amount > 0) entry.amounts.push(deal.amount);
    }

    const lossReasonsBreakdown = Array.from(reasonMap.entries())
      .map(([reason, data]) => ({
        reason,
        count: data.count,
        pctOfLosses: closedLost.length > 0 ? Math.round((data.count / closedLost.length) * 10000) / 100 : 0,
        avgDealSize: data.amounts.length > 0
          ? Math.round(data.amounts.reduce((s, v) => s + v, 0) / data.amounts.length) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    // Competitor mentions in loss reasons and notes
    const allCompetitorNames = [...competitorDomains];
    // Also detect generic competitive signals
    const competitorMentionMap = new Map<string, { count: number; amounts: number[]; segments: Set<string> }>();

    for (const deal of closedLost) {
      const textToSearch = [deal.closedLostReason ?? '', deal.ownerNotes ?? ''].join(' ');
      if (!textToSearch.trim()) continue;

      // Search for specific competitor names
      const found = findCompetitorMentions(textToSearch, allCompetitorNames);
      for (const comp of found) {
        if (!competitorMentionMap.has(comp)) {
          competitorMentionMap.set(comp, { count: 0, amounts: [], segments: new Set() });
        }
        const entry = competitorMentionMap.get(comp)!;
        entry.count++;
        if (deal.amount > 0) entry.amounts.push(deal.amount);
        if (deal.companyIndustry) entry.segments.add(deal.companyIndustry);
        if (deal.companySize && deal.companySize !== 'unknown') entry.segments.add(deal.companySize);
      }

      // If no specific competitor found but competitive signals detected, log as "Unknown Competitor"
      if (found.length === 0 && detectCompetitiveSignals(textToSearch)) {
        const key = 'Unknown Competitor';
        if (!competitorMentionMap.has(key)) {
          competitorMentionMap.set(key, { count: 0, amounts: [], segments: new Set() });
        }
        const entry = competitorMentionMap.get(key)!;
        entry.count++;
        if (deal.amount > 0) entry.amounts.push(deal.amount);
        if (deal.companyIndustry) entry.segments.add(deal.companyIndustry);
      }
    }

    const competitorMentions = Array.from(competitorMentionMap.entries())
      .map(([competitor, data]) => ({
        competitor,
        mentionCount: data.count,
        avgDealSizeLost: data.amounts.length > 0
          ? Math.round(data.amounts.reduce((s, v) => s + v, 0) / data.amounts.length) : 0,
        segmentsAffected: Array.from(data.segments),
      }))
      .sort((a, b) => b.mentionCount - a.mentionCount);

    // Win/loss pattern detection
    const winLossPatterns: string[] = [];
    const wonDeals = allDeals.filter((d) => d.isWon);

    // Pattern: win rate by deal size
    const smallDeals = allDeals.filter((d) => d.isClosed && d.amount > 0 && d.amount < 25000);
    const largeDeals = allDeals.filter((d) => d.isClosed && d.amount >= 25000);
    const smallWinRate = smallDeals.length > 5
      ? smallDeals.filter((d) => d.isWon).length / smallDeals.length : null;
    const largeWinRate = largeDeals.length > 5
      ? largeDeals.filter((d) => d.isWon).length / largeDeals.length : null;

    if (smallWinRate !== null && largeWinRate !== null) {
      if (smallWinRate > largeWinRate * 1.3) {
        winLossPatterns.push(
          `Win rate drops ${Math.round((smallWinRate - largeWinRate) * 100)}pp for deals >$25K ` +
          `(${Math.round(smallWinRate * 100)}% vs ${Math.round(largeWinRate * 100)}%). ` +
          `Consider whether large-deal sales process needs strengthening or if product-market fit is weaker upmarket.`,
        );
      } else if (largeWinRate > smallWinRate * 1.3) {
        winLossPatterns.push(
          `Win rate is ${Math.round((largeWinRate - smallWinRate) * 100)}pp higher for deals >$25K. ` +
          `This suggests stronger product-market fit upmarket — consider focusing GTM resources on larger accounts.`,
        );
      }
    }

    // Pattern: cycle time impact on win rate
    const avgCycleWon = wonDeals.length > 0
      ? wonDeals.reduce((s, d) => s + d.cycleTimeDays, 0) / wonDeals.length : 0;
    const avgCycleLost = closedLost.length > 0
      ? closedLost.reduce((s, d) => s + d.cycleTimeDays, 0) / closedLost.length : 0;

    if (avgCycleWon > 0 && avgCycleLost > 0) {
      if (avgCycleLost > avgCycleWon * 1.5) {
        winLossPatterns.push(
          `Lost deals take ${Math.round(avgCycleLost - avgCycleWon)} days longer on average than won deals ` +
          `(${Math.round(avgCycleLost)} vs ${Math.round(avgCycleWon)} days). ` +
          `Deals that stall past ${Math.round(avgCycleWon * 1.3)} days should trigger intervention workflows.`,
        );
      }
    }

    // Pattern: loss rate by source
    const sourceWinRates = new Map<string, { won: number; total: number }>();
    for (const deal of allDeals.filter((d) => d.isClosed)) {
      const ch = deal.sourceChannel;
      if (!sourceWinRates.has(ch)) sourceWinRates.set(ch, { won: 0, total: 0 });
      const entry = sourceWinRates.get(ch)!;
      entry.total++;
      if (deal.isWon) entry.won++;
    }
    const channelsWithEnoughData = Array.from(sourceWinRates.entries())
      .filter(([, data]) => data.total >= 10)
      .map(([ch, data]) => ({ channel: ch, winRate: data.won / data.total }));

    if (channelsWithEnoughData.length >= 2) {
      const sorted = channelsWithEnoughData.sort((a, b) => b.winRate - a.winRate);
      const best = sorted[0];
      const worst = sorted[sorted.length - 1];
      if (best.winRate > worst.winRate * 2) {
        winLossPatterns.push(
          `Channel win rates vary dramatically: "${best.channel}" wins ${Math.round(best.winRate * 100)}% ` +
          `vs "${worst.channel}" at ${Math.round(worst.winRate * 100)}%. ` +
          `Reallocating budget from "${worst.channel}" to "${best.channel}" could significantly improve overall conversion.`,
        );
      }
    }

    return {
      totalClosedLost: closedLost.length,
      lossReasonsBreakdown,
      competitorMentions,
      winLossPatterns,
    };
  }

  // ── Recommendation engine ───────────────────────────────────────────────

  private generateRecommendations(
    revenue: NonNullable<Out['revenueAnalysis']>,
    channels: z.infer<typeof ChannelScoreSchema>[],
    segments: z.infer<typeof SegmentAnalysisSchema>[],
    pipelines: z.infer<typeof PipelineHealthSchema>[],
    competitive: z.infer<typeof CompetitiveInsightSchema>,
    dataQuality: z.infer<typeof DataQualityReportSchema>,
    input: In,
  ): z.infer<typeof RecommendationSchema>[] {
    const recs: z.infer<typeof RecommendationSchema>[] = [];
    let recId = 1;

    // ── Data quality recommendations ────────────────────────────────────
    const lowCompleteness = dataQuality.propertyCompleteness
      .filter((p) => p.required && p.populatedPct < 80);
    if (lowCompleteness.length > 0) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'data_quality',
        title: 'Improve CRM data completeness for core deal properties',
        description: `${lowCompleteness.length} required properties have <80% fill rates: ` +
          `${lowCompleteness.map((p) => `${p.property} (${p.populatedPct}%)`).join(', ')}. ` +
          `This directly impacts analysis reliability and forecast accuracy. Implement required field validation on deal creation and run a backfill campaign.`,
        priority: 'critical',
        effort: 'medium',
        expectedImpact: 'Unlocks accurate revenue forecasting, channel attribution, and segment analysis',
        impactScore: 90,
        dataEvidence: `Analysis confidence is "${dataQuality.analysisConfidence}" due to data gaps`,
      });
    }

    const sourcePct = dataQuality.propertyCompleteness.find((p) => p.property === 'hs_analytics_source')?.populatedPct ?? 0;
    if (sourcePct < 60) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'data_quality',
        title: 'Enrich deal source attribution data',
        description: `Only ${sourcePct}% of deals have analytics source populated. Without attribution, channel investment decisions are guesswork. ` +
          `Implement UTM tracking, integrate marketing automation, and add source as a required field on manual deal creation.`,
        priority: 'high',
        effort: 'medium',
        expectedImpact: 'Enables data-driven channel investment decisions',
        impactScore: 80,
        dataEvidence: `${sourcePct}% source coverage makes channel scorecard unreliable for unlabeled deals`,
      });
    }

    // ── Channel investment recommendations ───────────────────────────────
    const highEfficiency = channels.filter((c) => c.efficiencyScore >= 70 && !c.sampleSizeWarning);
    const lowEfficiency = channels.filter((c) => c.efficiencyScore <= 30 && c.dealCount >= 10);
    const declining = channels.filter((c) => c.trend === 'declining' && c.dealCount >= 10);

    if (highEfficiency.length > 0) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'channel_investment',
        title: `Double down on top-performing channel(s): ${highEfficiency.map((c) => c.channel).join(', ')}`,
        description: `${highEfficiency.map((c) =>
          `"${c.channel}": ${c.winRate}% win rate, $${Math.round(c.avgDealSize / 1000)}K avg deal, ${c.avgCycleTimeDays}-day cycle`
        ).join('. ')}. These channels significantly outperform others on the efficiency composite. ` +
          `Increase investment by 20-40% and measure incremental returns over the next quarter.`,
        priority: 'high',
        effort: 'low',
        expectedImpact: `Estimated ${Math.round(highEfficiency.reduce((s, c) => s + c.totalRevenue, 0) * 0.3 / 1000)}K incremental revenue from 30% volume increase`,
        impactScore: 85,
        dataEvidence: `Efficiency scores: ${highEfficiency.map((c) => `${c.channel}=${c.efficiencyScore}`).join(', ')}`,
      });
    }

    if (lowEfficiency.length > 0) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'channel_investment',
        title: `Audit underperforming channel(s): ${lowEfficiency.map((c) => c.channel).join(', ')}`,
        description: `${lowEfficiency.map((c) =>
          `"${c.channel}": ${c.winRate}% win rate, $${Math.round(c.avgDealSize / 1000)}K avg deal, ${c.avgCycleTimeDays}-day cycle, efficiency ${c.efficiencyScore}/100`
        ).join('. ')}. Consider reallocating budget to higher-performing channels or investigating root cause ` +
          `(lead quality, targeting, sales process for these leads).`,
        priority: 'medium',
        effort: 'medium',
        expectedImpact: 'Reduce wasted spend and improve overall blended conversion rate',
        impactScore: 65,
        dataEvidence: `Efficiency scores: ${lowEfficiency.map((c) => `${c.channel}=${c.efficiencyScore}`).join(', ')}`,
      });
    }

    if (declining.length > 0) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'channel_investment',
        title: `Investigate declining channels: ${declining.map((c) => c.channel).join(', ')}`,
        description: `These channels show declining win rates over the last 3 months vs prior 3 months. ` +
          `Possible causes: market saturation, increased competition, targeting drift, or seasonal effects. ` +
          `Run a root cause analysis before the next budget cycle.`,
        priority: 'medium',
        effort: 'low',
        expectedImpact: 'Prevent continued deterioration of channel ROI',
        impactScore: 60,
        dataEvidence: `Declining trend detected in: ${declining.map((c) => c.channel).join(', ')}`,
      });
    }

    // ── Segment focus recommendations ──────────────────────────────────
    const topSegments = segments.filter((s) => s.fitScore >= 60 && !s.sampleSizeWarning).slice(0, 3);
    const underservedSegments = segments.filter((s) => s.fitScore >= 50 && s.dealCount < 20 && !s.sampleSizeWarning);

    if (topSegments.length > 0) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'segment_focus',
        title: `Prioritize best-fit segments: ${topSegments.map((s) => s.segment).join(', ')}`,
        description: `These segments show the strongest product-market fit based on win rate, deal size, cycle time, and expansion rate. ` +
          `${topSegments.map((s) =>
            `"${s.segment}": ${s.winRate}% win rate, $${Math.round(s.avgDealSize / 1000)}K avg, ` +
            `${s.expansionRate ?? 0}% expansion rate, fit score ${s.fitScore}/100`
          ).join('. ')}. Concentrate ICP definition and outbound efforts on these segments.`,
        priority: 'high',
        effort: 'medium',
        expectedImpact: 'Focus resources on segments with proven product-market fit to improve win rates and reduce CAC',
        impactScore: 80,
        dataEvidence: `Fit scores: ${topSegments.map((s) => `${s.segment}=${s.fitScore}`).join(', ')}`,
      });
    }

    if (underservedSegments.length > 0) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'segment_focus',
        title: `Explore high-potential underserved segments`,
        description: `${underservedSegments.map((s) => `"${s.segment}"`).join(', ')} show strong fit scores but low deal volume. ` +
          `This could indicate untapped opportunity. Run targeted campaigns to these segments to validate at higher volume.`,
        priority: 'medium',
        effort: 'medium',
        expectedImpact: 'Discover new growth vectors in high-fit, low-penetration segments',
        impactScore: 55,
        dataEvidence: `High fit (${underservedSegments.map((s) => s.fitScore).join(', ')}) but low volume (${underservedSegments.map((s) => s.dealCount).join(', ')} deals)`,
      });
    }

    // ── Pipeline optimization recommendations ───────────────────────────
    for (const pipeline of pipelines) {
      const bottlenecks = pipeline.stages.filter((s) => s.isBottleneck);
      if (bottlenecks.length > 0) {
        recs.push({
          id: `rec_${recId++}`,
          category: 'pipeline_optimization',
          title: `Clear pipeline bottleneck(s) in "${pipeline.pipelineName}"`,
          description: `${bottlenecks.map((b) => `Stage "${b.stageName}": ${b.bottleneckReason}`).join('. ')}. ` +
            `Bottlenecks slow velocity and inflate cycle times. Review stage exit criteria, add sales enablement content, ` +
            `or implement automated nudge workflows for deals exceeding time-in-stage thresholds.`,
          priority: 'high',
          effort: 'medium',
          expectedImpact: `Unblock $${Math.round(bottlenecks.reduce((s, b) => s + b.valueInStage, 0) / 1000)}K in stuck pipeline value`,
          impactScore: 75,
          dataEvidence: bottlenecks.map((b) => `${b.stageName}: ${b.dealsInStage} deals, $${Math.round(b.valueInStage / 1000)}K`).join('; '),
        });
      }

      if (pipeline.staleDealCount > 5) {
        recs.push({
          id: `rec_${recId++}`,
          category: 'pipeline_optimization',
          title: `Clean up ${pipeline.staleDealCount} stale deals ($${Math.round(pipeline.staleDealValue / 1000)}K)`,
          description: `${pipeline.staleDealCount} deals in "${pipeline.pipelineName}" have been open >30 days without progression. ` +
            `Stale deals inflate pipeline value and distort forecasts. Implement a weekly pipeline hygiene review and ` +
            `auto-archive deals that exceed 2x the average cycle time (${pipeline.velocityMetrics.avgCycleTimeDays} days).`,
          priority: 'medium',
          effort: 'low',
          expectedImpact: 'Improve forecast accuracy and free up rep capacity from dead opportunities',
          impactScore: 55,
          dataEvidence: `${pipeline.staleDealCount} deals, $${Math.round(pipeline.staleDealValue / 1000)}K stale value`,
        });
      }

      if (pipeline.velocityMetrics.pipelineCoverageRatio !== undefined &&
          pipeline.velocityMetrics.pipelineCoverageRatio < 3) {
        recs.push({
          id: `rec_${recId++}`,
          category: 'pipeline_optimization',
          title: `Pipeline coverage below 3x target — increase pipeline generation`,
          description: `Weighted pipeline coverage is ${pipeline.velocityMetrics.pipelineCoverageRatio}x vs quarterly target ` +
            `of $${Math.round((input.revenueTargetQuarterly ?? 0) / 1000)}K. Best practice is 3-4x coverage. ` +
            `Accelerate top-of-funnel activity in highest-efficiency channels and expand outbound to best-fit segments.`,
          priority: 'critical',
          effort: 'high',
          expectedImpact: `Need $${Math.round(((input.revenueTargetQuarterly ?? 0) * 3 - pipeline.weightedPipelineValue) / 1000)}K additional weighted pipeline`,
          impactScore: 95,
          dataEvidence: `${pipeline.velocityMetrics.pipelineCoverageRatio}x coverage vs recommended 3-4x`,
        });
      }
    }

    // ── GTM motion recommendations ──────────────────────────────────────
    // Determine recommended GTM motion based on deal data patterns
    const avgAllDealSize = revenue.avgDealSize;
    const avgAllCycleTime = channels.length > 0
      ? Math.round(channels.reduce((s, c) => s + c.avgCycleTimeDays * c.dealCount, 0) / Math.max(channels.reduce((s, c) => s + c.dealCount, 0), 1))
      : 0;

    if (avgAllDealSize < 10000 && avgAllCycleTime < 30) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'gtm_motion',
        title: 'Data suggests product-led growth (PLG) motion',
        description: `Average deal size ($${Math.round(avgAllDealSize / 1000)}K) and cycle time (${avgAllCycleTime} days) ` +
          `are consistent with a PLG motion. Consider introducing a free trial or freemium tier, ` +
          `implementing product-qualified lead (PQL) scoring in HubSpot, and building self-serve onboarding flows. ` +
          `PLG reduces CAC and scales more efficiently at this deal size.`,
        priority: 'high',
        effort: 'high',
        expectedImpact: 'Reduce CAC by 30-50% and accelerate pipeline velocity for sub-$10K deals',
        impactScore: 70,
        dataEvidence: `Avg deal $${Math.round(avgAllDealSize / 1000)}K, avg cycle ${avgAllCycleTime} days`,
      });
    } else if (avgAllDealSize > 50000 && avgAllCycleTime > 60) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'gtm_motion',
        title: 'Data supports enterprise sales-led motion',
        description: `Average deal size ($${Math.round(avgAllDealSize / 1000)}K) and cycle time (${avgAllCycleTime} days) ` +
          `indicate an enterprise sales-led motion. Focus on account-based marketing (ABM), ` +
          `named account territories, multi-threading strategies, and executive sponsorship programs. ` +
          `Invest in solution engineering and custom demo capabilities.`,
        priority: 'high',
        effort: 'high',
        expectedImpact: 'Improve enterprise win rates and deal sizes through dedicated sales motion',
        impactScore: 70,
        dataEvidence: `Avg deal $${Math.round(avgAllDealSize / 1000)}K, avg cycle ${avgAllCycleTime} days`,
      });
    } else {
      recs.push({
        id: `rec_${recId++}`,
        category: 'gtm_motion',
        title: 'Consider hybrid GTM motion (PLG + sales-assisted)',
        description: `Deal size ($${Math.round(avgAllDealSize / 1000)}K avg) and cycle time (${avgAllCycleTime} days) ` +
          `suggest a hybrid approach: self-serve for smaller deals, sales-assisted for mid-market, ` +
          `and dedicated AE coverage for enterprise. Implement tiered lead routing in HubSpot ` +
          `based on deal size signals and company firmographics.`,
        priority: 'medium',
        effort: 'high',
        expectedImpact: 'Optimize resource allocation by matching sales effort to deal potential',
        impactScore: 65,
        dataEvidence: `Avg deal $${Math.round(avgAllDealSize / 1000)}K, avg cycle ${avgAllCycleTime} days — between PLG and enterprise thresholds`,
      });
    }

    // ── Competitive response recommendations ────────────────────────────
    if (competitive.competitorMentions.length > 0) {
      const topCompetitor = competitive.competitorMentions[0];
      recs.push({
        id: `rec_${recId++}`,
        category: 'competitive_response',
        title: `Build competitive battle card for "${topCompetitor.competitor}"`,
        description: `"${topCompetitor.competitor}" appears in ${topCompetitor.mentionCount} lost deal records, ` +
          `with $${Math.round(topCompetitor.avgDealSizeLost / 1000)}K average lost deal size. ` +
          `Affected segments: ${topCompetitor.segmentsAffected.join(', ') || 'unknown'}. ` +
          `Create sales battle cards, competitive positioning guides, and objection handling playbooks. ` +
          `Track competitive win/loss rate monthly.`,
        priority: 'high',
        effort: 'medium',
        expectedImpact: `Recover portion of $${Math.round(topCompetitor.avgDealSizeLost * topCompetitor.mentionCount / 1000)}K in competitive losses`,
        impactScore: 70,
        dataEvidence: `${topCompetitor.mentionCount} mentions, $${Math.round(topCompetitor.avgDealSizeLost / 1000)}K avg lost deal`,
      });
    }

    const noReasonPct = competitive.lossReasonsBreakdown
      .find((r) => r.reason === 'No reason specified');
    if (noReasonPct && noReasonPct.pctOfLosses > 30) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'competitive_response',
        title: 'Implement mandatory closed-lost reason capture',
        description: `${noReasonPct.pctOfLosses}% of closed-lost deals have no reason specified. ` +
          `This is a critical intelligence gap. Make closed-lost reason a required field, ` +
          `create a standardized dropdown with common reasons, and implement a post-loss review process.`,
        priority: 'high',
        effort: 'low',
        expectedImpact: 'Enable pattern detection in losses to inform product, pricing, and competitive strategy',
        impactScore: 75,
        dataEvidence: `${noReasonPct.count} of ${competitive.totalClosedLost} lost deals missing reason`,
      });
    }

    // ── Seasonality recommendation ─────────────────────────────────────
    if (revenue.seasonalityDetected) {
      recs.push({
        id: `rec_${recId++}`,
        category: 'channel_investment',
        title: 'Align GTM spending with detected seasonality',
        description: `${revenue.seasonalityPattern} ` +
          `Front-load pipeline generation 60-90 days before peak periods. Reduce spend during historically low months ` +
          `and reallocate to content creation and enablement activities.`,
        priority: 'medium',
        effort: 'low',
        expectedImpact: 'Improve marketing ROI by 15-25% through seasonality-aligned spend',
        impactScore: 55,
        dataEvidence: revenue.seasonalityPattern ?? 'Seasonality detected in monthly revenue',
      });
    }

    // Sort by impact score descending
    recs.sort((a, b) => b.impactScore - a.impactScore);
    return recs;
  }
}

export default new GtmStrategySkill();
