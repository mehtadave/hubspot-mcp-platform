import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

// ─── Constants: HubSpot Platform Limits & Thresholds ─────────────────────────

const LIMITS = {
  /** Maximum events returned per single search API call. */
  MAX_EVENTS_PER_PAGE: 100,
  /** Maximum total pages to paginate through before stopping (safety cap). */
  MAX_PAGINATION_PAGES: 50,
  /** HubSpot Analytics API burst rate limit (per 10-second window). */
  RATE_LIMIT_BURST: 100,
  /** Maximum date range span in days before we warn about data volume. */
  MAX_DATE_RANGE_DAYS: 90,
  /** Minimum date range span in days for meaningful intent analysis. */
  MIN_DATE_RANGE_DAYS: 3,
  /** Maximum contacts in a single batch read request. */
  MAX_BATCH_SIZE: 100,
  /** Maximum companies in a single batch read request. */
  MAX_COMPANY_BATCH_SIZE: 100,
  /** Default recency decay half-life in days (signals lose half their weight). */
  DEFAULT_RECENCY_HALF_LIFE_DAYS: 7,
  /** Minimum number of page-view events required for reliable analysis. */
  MIN_EVENTS_FOR_ANALYSIS: 50,
  /** Maximum number of visitors to process (memory safety). */
  MAX_VISITOR_PROCESSING_CAP: 10_000,
} as const;

// ─── Intent Signal Definitions ───────────────────────────────────────────────

/**
 * Weighted intent signals used to score visitor buying intent.
 *
 * Each signal has:
 * - `weight`: Base score contribution (0–100 scale)
 * - `urlPatterns`: Regex patterns matched against visited page URLs
 * - `detect`: A function that checks behavioral/structural conditions
 *
 * Weights are calibrated based on common B2B SaaS conversion funnels:
 *   - Pricing/demo pages signal strong bottom-of-funnel intent
 *   - Case studies and product pages signal mid-funnel evaluation
 *   - Blog/resource pages signal top-of-funnel awareness
 */
interface IntentSignalDefinition {
  /** Human-readable signal name. */
  name: string;
  /** Signal category for reporting. */
  category: 'page_type' | 'behavior' | 'engagement' | 'firmographic';
  /** Base weight (0–100). Higher = stronger buying intent. */
  weight: number;
  /** URL patterns that trigger this signal. Empty array = behavior-only. */
  urlPatterns: RegExp[];
  /** Optional behavioral detection function. */
  detect?: (visitor: VisitorAggregate, config: ScoringConfig) => boolean;
  /** Description for reports. */
  description: string;
}

const INTENT_SIGNALS: Record<string, IntentSignalDefinition> = {
  pricing_page: {
    name: 'Pricing Page Visit',
    category: 'page_type',
    weight: 30,
    urlPatterns: [/\/pricing\b/i, /\/plans\b/i, /\/packages\b/i, /\/cost\b/i],
    description: 'Visited pricing or plans page — strong bottom-of-funnel signal',
  },
  demo_request: {
    name: 'Demo/Trial Page Visit',
    category: 'page_type',
    weight: 35,
    urlPatterns: [
      /\/demo\b/i, /\/request-demo\b/i, /\/book-a-demo\b/i, /\/free-trial\b/i,
      /\/get-started\b/i, /\/schedule\b/i, /\/book-a-call\b/i,
    ],
    description: 'Visited demo request or trial page — strongest intent signal',
  },
  case_study: {
    name: 'Case Study View',
    category: 'page_type',
    weight: 20,
    urlPatterns: [/\/case-stud/i, /\/customer-stor/i, /\/success-stor/i, /\/testimonial/i],
    description: 'Viewed case studies — evaluating social proof',
  },
  product_page: {
    name: 'Product/Feature Page',
    category: 'page_type',
    weight: 15,
    urlPatterns: [
      /\/product\b/i, /\/features\b/i, /\/solutions\b/i, /\/platform\b/i,
      /\/capabilities\b/i, /\/integrations\b/i,
    ],
    description: 'Visited product or feature pages — actively researching',
  },
  comparison_page: {
    name: 'Comparison/Alternative Page',
    category: 'page_type',
    weight: 25,
    urlPatterns: [/\/compare\b/i, /\/vs\b/i, /\/alternative/i, /\/competitor/i],
    description: 'Visited comparison pages — evaluating against competitors',
  },
  multiple_sessions: {
    name: 'Multiple Sessions',
    category: 'behavior',
    weight: 15,
    urlPatterns: [],
    detect: (v) => v.sessionCount >= 2,
    description: 'Returned for multiple sessions — sustained interest',
  },
  return_visitor: {
    name: 'Frequent Return Visitor',
    category: 'behavior',
    weight: 25,
    urlPatterns: [],
    detect: (v) => v.sessionCount >= 3,
    description: 'Returned 3+ times — high engagement pattern',
  },
  high_page_depth: {
    name: 'Deep Content Exploration',
    category: 'engagement',
    weight: 15,
    urlPatterns: [],
    detect: (v, cfg) => v.totalPageViews >= cfg.highPageDepthThreshold,
    description: 'Viewed many pages per visit — thorough evaluation',
  },
  long_session_duration: {
    name: 'Extended Session Duration',
    category: 'engagement',
    weight: 10,
    urlPatterns: [],
    detect: (v, cfg) => v.avgSessionDurationMs > cfg.longSessionThresholdMs,
    description: 'Spent significant time on site — deeply engaged',
  },
  form_partial_fill: {
    name: 'Form Interaction',
    category: 'engagement',
    weight: 20,
    urlPatterns: [/\/contact\b/i, /\/signup\b/i, /\/register\b/i, /\/form\b/i, /\/subscribe\b/i],
    description: 'Visited form/signup pages — considering conversion',
  },
  content_download: {
    name: 'Content Download',
    category: 'engagement',
    weight: 18,
    urlPatterns: [/\/download\b/i, /\/ebook\b/i, /\/whitepaper\b/i, /\/report\b/i, /\/guide\b/i],
    description: 'Visited content download pages — exchanging info for value',
  },
  career_page: {
    name: 'Career Page (Exclusion)',
    category: 'page_type',
    weight: -20,
    urlPatterns: [/\/career/i, /\/jobs\b/i, /\/hiring\b/i, /\/openings\b/i, /\/work-with-us\b/i],
    description: 'Visited careers page — likely a job seeker, not a buyer',
  },
  support_page: {
    name: 'Support/Help Page',
    category: 'page_type',
    weight: -10,
    urlPatterns: [/\/support\b/i, /\/help\b/i, /\/knowledge-base\b/i, /\/docs\b/i, /\/faq\b/i],
    description: 'Visited support pages — likely an existing customer',
  },
} as const;

// ─── Scoring Configuration ───────────────────────────────────────────────────

interface ScoringConfig {
  /** Page views needed to trigger "high page depth" signal. */
  highPageDepthThreshold: number;
  /** Session duration (ms) needed to trigger "long session" signal. */
  longSessionThresholdMs: number;
  /** Recency decay half-life in days. */
  recencyHalfLifeDays: number;
  /** Maximum possible raw score before normalization. */
  maxRawScore: number;
}

const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  highPageDepthThreshold: 5,
  longSessionThresholdMs: 5 * 60 * 1000, // 5 minutes
  recencyHalfLifeDays: LIMITS.DEFAULT_RECENCY_HALF_LIFE_DAYS,
  maxRawScore: 200,
};

// ─── Segment Definitions ─────────────────────────────────────────────────────

/**
 * Visitor segments based on normalized intent score (0–100).
 * Each segment includes recommended next actions for sales/marketing alignment.
 */
interface SegmentDefinition {
  name: 'Hot' | 'Warm' | 'Cool' | 'Cold';
  minScore: number;
  maxScore: number;
  color: string;
  recommendedActions: string[];
}

const DEFAULT_SEGMENTS: SegmentDefinition[] = [
  {
    name: 'Hot',
    minScore: 75,
    maxScore: 100,
    color: '#e74c3c',
    recommendedActions: [
      'Route to sales immediately for personalized outreach',
      'Trigger real-time Slack notification to assigned rep',
      'Enroll in high-intent nurture sequence with demo CTA',
      'Add to retargeting audience for bottom-funnel ads',
    ],
  },
  {
    name: 'Warm',
    minScore: 50,
    maxScore: 74,
    color: '#f39c12',
    recommendedActions: [
      'Enroll in mid-funnel email nurture with case studies',
      'Add to remarketing audience with product-focused ads',
      'Score in CRM — monitor for upgrade to Hot segment',
      'Send personalized content based on pages viewed',
    ],
  },
  {
    name: 'Cool',
    minScore: 25,
    maxScore: 49,
    color: '#3498db',
    recommendedActions: [
      'Add to general nurture drip campaign',
      'Serve educational content ads',
      'Monitor for increased engagement',
      'Consider for quarterly outreach batch',
    ],
  },
  {
    name: 'Cold',
    minScore: 0,
    maxScore: 24,
    color: '#95a5a6',
    recommendedActions: [
      'No immediate action — continue passive tracking',
      'Include in broad awareness campaigns only',
      'Re-evaluate if engagement pattern changes',
    ],
  },
];

// ─── Internal Types ──────────────────────────────────────────────────────────

/** Aggregated per-visitor data built from raw events. */
interface VisitorAggregate {
  visitorId: string;
  contactId: string | null;
  email: string | null;
  pages: PageVisit[];
  uniqueUrls: Set<string>;
  sessionIds: Set<string>;
  sessionCount: number;
  totalPageViews: number;
  firstSeenTs: number;
  lastSeenTs: number;
  avgSessionDurationMs: number;
  /** Earliest session start and latest event per session, for duration calc. */
  sessionBounds: Map<string, { start: number; end: number }>;
}

interface PageVisit {
  url: string;
  timestamp: number;
  sessionId: string;
}

/** Pre-flight check result (mirrors workflow_builder pattern). */
interface PreflightResult {
  errors: Array<{ code: string; message: string; fix: string }>;
  warnings: Warning[];
  resourceEstimate: {
    estimatedApiCalls: number;
    estimatedEventVolume: string;
    estimatedProcessingTimeMs: number;
  };
  requestCount: number;
}

type Warning = z.infer<typeof WarningSchema>;

// ─── Zod Schemas ─────────────────────────────────────────────────────────────

const WarningSchema = z.object({
  code: z.string(),
  message: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
});

const IntentSignalWeightOverrideSchema = z.object({
  signal: z.string().describe('Signal key from the intent signal registry'),
  weight: z.number().min(-100).max(100).describe('Override weight for this signal'),
});

const SegmentThresholdOverrideSchema = z.object({
  hot: z.number().min(0).max(100).default(75).describe('Minimum score for Hot segment'),
  warm: z.number().min(0).max(100).default(50).describe('Minimum score for Warm segment'),
  cool: z.number().min(0).max(100).default(25).describe('Minimum score for Cool segment'),
});

const CustomUrlPatternSchema = z.object({
  name: z.string().min(1).describe('Pattern name for reporting'),
  pattern: z.string().min(1).describe('Regex pattern to match against page URLs'),
  weight: z.number().min(-100).max(100).describe('Score weight when matched'),
});

const Input = z.object({
  dateRange: z.object({
    start: z.string().describe('Start date in ISO 8601 format (e.g. 2025-01-01 or 2025-01-01T00:00:00Z)'),
    end: z.string().describe('End date in ISO 8601 format (e.g. 2025-01-31 or 2025-01-31T23:59:59Z)'),
  }).describe('Date range to analyze — wider ranges yield more reliable scoring'),

  intentSignals: z.array(z.string()).default(
    Object.keys(INTENT_SIGNALS),
  ).describe('Intent signal keys to evaluate. Defaults to all signals. See signal registry for available keys.'),

  signalWeightOverrides: z.array(IntentSignalWeightOverrideSchema).optional().describe(
    'Override default weights for specific signals. Useful for industry-specific tuning.',
  ),

  customUrlPatterns: z.array(CustomUrlPatternSchema).optional().describe(
    'Additional URL patterns to match beyond built-in signals. Use for product-specific pages.',
  ),

  segmentThresholds: SegmentThresholdOverrideSchema.optional().describe(
    'Override default segment score thresholds (Hot >= 75, Warm >= 50, Cool >= 25, Cold < 25)',
  ),

  scoringConfig: z.object({
    highPageDepthThreshold: z.number().int().min(2).max(50).default(5).describe('Pages per visit to trigger high depth signal'),
    longSessionMinutes: z.number().min(1).max(60).default(5).describe('Minutes on site to trigger long session signal'),
    recencyHalfLifeDays: z.number().min(1).max(30).default(7).describe('Days until a signal loses half its weight'),
  }).optional().describe('Fine-tune the behavioral scoring model'),

  minPageViews: z.number().int().min(1).max(100).default(2).describe(
    'Minimum total page views to include a visitor in analysis',
  ),

  includeAnonymous: z.boolean().default(true).describe(
    'Include anonymous visitors resolved via company identification (HubSpot Prospects tool)',
  ),

  enrichWithCrm: z.boolean().default(true).describe(
    'Cross-reference visitors with CRM contacts, companies, and deals for richer context',
  ),

  companyFilters: z.object({
    minEmployees: z.number().int().optional().describe('Minimum company employee count'),
    maxEmployees: z.number().int().optional().describe('Maximum company employee count'),
    industries: z.array(z.string()).optional().describe('Include only these industries'),
    excludeIndustries: z.array(z.string()).optional().describe('Exclude these industries'),
    countries: z.array(z.string()).optional().describe('Include only these countries'),
  }).optional().describe('Filter identified companies by firmographic criteria'),

  limit: z.number().int().min(10).max(500).default(100).describe(
    'Maximum number of visitors to return in the report (sorted by intent score descending)',
  ),

  dryRun: z.boolean().default(false).describe(
    'If true, runs all pre-flight checks and returns resource estimates without making analytics API calls. ' +
    'Use to validate inputs and preview expected API usage.',
  ),
});
type In = z.infer<typeof Input>;

// ─── Output Schemas ──────────────────────────────────────────────────────────

const VisitorScoreSchema = z.object({
  visitorId: z.string(),
  contactId: z.string().nullable(),
  email: z.string().nullable(),
  companyName: z.string().nullable(),
  companyDomain: z.string().nullable(),
  lifecycleStage: z.string().nullable().describe('HubSpot lifecycle stage if known'),
  dealStage: z.string().nullable().describe('Active deal stage if visitor is associated with a deal'),
  intentScore: z.number().min(0).max(100).describe('Normalized intent score (0–100)'),
  rawScore: z.number().describe('Raw weighted score before normalization'),
  segment: z.enum(['Hot', 'Warm', 'Cool', 'Cold']),
  detectedSignals: z.array(z.object({
    signal: z.string(),
    name: z.string(),
    category: z.string(),
    weight: z.number(),
    recencyMultiplier: z.number().describe('Recency decay factor applied (1.0 = recent, 0.0 = fully decayed)'),
    effectiveWeight: z.number().describe('Weight after recency decay'),
    evidence: z.string().describe('Specific URL or behavior that triggered this signal'),
  })).describe('All intent signals detected for this visitor'),
  pageViews: z.number(),
  uniquePages: z.number(),
  sessions: z.number(),
  avgSessionDurationMinutes: z.number(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  daysSinceLastVisit: z.number(),
  topPages: z.array(z.string()).describe('Most-visited unique pages (up to 10)'),
});

const SegmentSummarySchema = z.object({
  segment: z.enum(['Hot', 'Warm', 'Cool', 'Cold']),
  count: z.number(),
  percentage: z.number(),
  avgScore: z.number(),
  avgPageViews: z.number(),
  avgSessions: z.number(),
  topSignals: z.array(z.string()).describe('Most common signals in this segment'),
  recommendedActions: z.array(z.string()),
});

const CompanySummarySchema = z.object({
  companyName: z.string(),
  domain: z.string(),
  visitorCount: z.number(),
  avgIntentScore: z.number(),
  maxIntentScore: z.number(),
  topSegment: z.enum(['Hot', 'Warm', 'Cool', 'Cold']),
  industry: z.string().nullable(),
  employeeCount: z.string().nullable(),
  lifecycleStage: z.string().nullable(),
  activeDeal: z.boolean(),
  topSignals: z.array(z.string()),
});

const TrendDataPointSchema = z.object({
  date: z.string(),
  visitors: z.number(),
  avgScore: z.number(),
  hotCount: z.number(),
  warmCount: z.number(),
});

const ResourceImpactSchema = z.object({
  estimatedApiCalls: z.number().describe('Total HubSpot API calls made or estimated'),
  eventsFetched: z.number().describe('Total page-view events retrieved'),
  visitorsProcessed: z.number().describe('Unique visitors analyzed'),
  companiesEnriched: z.number().describe('Companies cross-referenced with CRM'),
  dataVolumeEstimate: z.string().describe('Human-readable data volume estimate'),
});

const Output = z.object({
  dryRun: z.boolean(),
  summary: z.object({
    dateRange: z.object({ start: z.string(), end: z.string() }),
    totalEventsAnalyzed: z.number(),
    totalUniqueVisitors: z.number(),
    qualifiedVisitors: z.number().describe('Visitors meeting minPageViews threshold'),
    scoredVisitors: z.number().describe('Visitors with at least one intent signal'),
  }),
  segmentDistribution: z.array(SegmentSummarySchema).describe('Breakdown by intent segment'),
  visitors: z.array(VisitorScoreSchema).describe('Individual visitor scores, sorted by intent descending'),
  companySummary: z.array(CompanySummarySchema).describe('Company-level aggregation of visitor intent'),
  trends: z.array(TrendDataPointSchema).describe('Daily trend data for the analysis period'),
  recommendations: z.array(z.object({
    priority: z.enum(['high', 'medium', 'low']),
    action: z.string(),
    reason: z.string(),
    affectedSegment: z.string().optional(),
  })).describe('Actionable recommendations based on the analysis'),
  resourceImpact: ResourceImpactSchema,
  warnings: z.array(WarningSchema),
  listCreationSuggestions: z.array(z.object({
    name: z.string(),
    description: z.string(),
    filterCriteria: z.string(),
    estimatedSize: z.number(),
    useCase: z.string(),
  })).describe('Suggested HubSpot lists to create based on analysis results'),
});
type Out = z.infer<typeof Output>;

// ─── Skill Implementation ────────────────────────────────────────────────────

/**
 * Analyzes website visitor behavior to identify buying intent signals.
 *
 * This skill fetches page-view events from HubSpot's Events API, aggregates
 * them per visitor, applies a multi-dimensional weighted scoring model with
 * recency decay, and segments visitors into actionable tiers (Hot/Warm/Cool/Cold).
 *
 * When CRM enrichment is enabled, it cross-references visitors with known
 * contacts, companies, and deals to provide full-funnel context.
 *
 * This is a **read-only** analysis skill — it never creates, updates, or
 * deletes any HubSpot records. The resource impact section estimates API
 * call volume so callers can plan accordingly.
 */
class IntentWebsiteVisitorsSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'intent_website_visitors',
    description:
      'Analyze website visitor behavior to identify buying intent signals. Scores visitors using a ' +
      'multi-dimensional weighted model (page-type signals, visit frequency, session depth, recency decay, ' +
      'firmographic enrichment) and segments them into Hot/Warm/Cool/Cold tiers with recommended actions. ' +
      'Cross-references with CRM contacts, companies, and deals. Supports dry-run mode for pre-flight validation.',
    hub: 'marketing',
    requiredScopes: ['analytics.read', 'crm.objects.contacts.read', 'crm.objects.companies.read'],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  // ─── Main Execution ─────────────────────────────────────────────────────

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let totalRequests = 0;

    try {
      // ── Step 1: Pre-flight validation ──────────────────────────────
      const preflight = await this.runPreflightChecks(input, ctx);
      totalRequests += preflight.requestCount;

      // Hard errors block execution
      if (preflight.errors.length > 0) {
        const errorSummary = preflight.errors
          .map((e) => `[${e.code}] ${e.message}\n  Fix: ${e.fix}`)
          .join('\n\n');
        return this.fail(
          'PREFLIGHT_VALIDATION_FAILED',
          `Analysis cannot proceed — ${preflight.errors.length} issue(s) found:\n\n${errorSummary}`,
          false,
          start,
          totalRequests,
        );
      }

      // ── Step 2: Dry-run mode — return estimates without fetching data ─
      if (input.dryRun) {
        return this.success(
          this.buildDryRunOutput(input, preflight),
          start,
          totalRequests,
        );
      }

      // ── Step 3: Fetch page-view events from HubSpot ────────────────
      const { events, fetchRequestCount } = await this.fetchPageViewEvents(input, ctx);
      totalRequests += fetchRequestCount;

      // ── Step 4: Aggregate events into per-visitor profiles ─────────
      const visitorAggregates = this.aggregateVisitorData(events, input);

      // ── Step 5: Score and segment visitors ─────────────────────────
      const scoringConfig = this.buildScoringConfig(input);
      const effectiveWeights = this.buildEffectiveWeights(input);
      const segments = this.buildSegmentDefinitions(input);
      const now = Date.now();

      const scoredVisitors: Array<{
        aggregate: VisitorAggregate;
        score: number;
        rawScore: number;
        segment: SegmentDefinition;
        signals: Array<{
          signal: string;
          name: string;
          category: string;
          weight: number;
          recencyMultiplier: number;
          effectiveWeight: number;
          evidence: string;
        }>;
      }> = [];

      for (const [, visitor] of visitorAggregates) {
        if (visitor.totalPageViews < input.minPageViews) continue;

        const { signals, rawScore } = this.scoreVisitor(
          visitor, effectiveWeights, scoringConfig, now, input,
        );
        if (signals.length === 0) continue;

        const normalizedScore = Math.min(100, Math.round(
          (rawScore / scoringConfig.maxRawScore) * 100,
        ));
        const segment = this.assignSegment(normalizedScore, segments);

        scoredVisitors.push({
          aggregate: visitor,
          score: normalizedScore,
          rawScore,
          segment,
          signals,
        });
      }

      // Sort by score descending
      scoredVisitors.sort((a, b) => b.score - a.score);

      // ── Step 6: CRM enrichment ─────────────────────────────────────
      let crmData: CrmEnrichmentResult = {
        contactMap: new Map(),
        companyMap: new Map(),
        dealMap: new Map(),
        requestCount: 0,
      };
      if (input.enrichWithCrm) {
        crmData = await this.enrichWithCrmData(scoredVisitors, ctx);
        totalRequests += crmData.requestCount;
      }

      // ── Step 7: Apply company filters (post-enrichment) ────────────
      const filteredVisitors = this.applyCompanyFilters(scoredVisitors, crmData, input);

      // ── Step 8: Build output ───────────────────────────────────────
      const output = this.buildOutput(
        input, events.length, visitorAggregates.size,
        filteredVisitors, segments, crmData, preflight, totalRequests,
      );

      // ── Step 9: Audit log ──────────────────────────────────────────
      await ctx.auditLogger.log({
        user: ctx.user,
        action: 'intent_website_visitors',
        target: `analysis:${input.dateRange.start}/${input.dateRange.end}`,
        input: {
          dateRange: input.dateRange,
          signalCount: input.intentSignals.length,
          limit: input.limit,
          dryRun: false,
          visitorsScored: filteredVisitors.length,
        },
        result: 'success',
      });

      return this.success(output, start, totalRequests);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const enriched = this.enrichApiError(msg, input);
      return this.fail(enriched.code, enriched.message, enriched.retryable, start, totalRequests);
    }
  }

  // ─── Pre-flight Checks ──────────────────────────────────────────────────

  /**
   * Runs all validation checks before executing the analysis.
   * Returns hard errors (block execution) and soft warnings (informational).
   */
  private async runPreflightChecks(input: In, ctx: SkillContext): Promise<PreflightResult> {
    const errors: PreflightResult['errors'] = [];
    const warnings: Warning[] = [];
    let requestCount = 0;

    // ── Check 1: Date range validation ──────────────────────────────
    const startDate = new Date(input.dateRange.start);
    const endDate = new Date(input.dateRange.end);
    const now = new Date();

    if (isNaN(startDate.getTime())) {
      errors.push({
        code: 'INVALID_START_DATE',
        message: `Start date "${input.dateRange.start}" is not valid ISO 8601.`,
        fix: 'Use ISO 8601 format: YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ (e.g., 2025-01-01T00:00:00Z).',
      });
    }
    if (isNaN(endDate.getTime())) {
      errors.push({
        code: 'INVALID_END_DATE',
        message: `End date "${input.dateRange.end}" is not valid ISO 8601.`,
        fix: 'Use ISO 8601 format: YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ (e.g., 2025-01-31T23:59:59Z).',
      });
    }

    if (!isNaN(startDate.getTime()) && !isNaN(endDate.getTime())) {
      if (startDate >= endDate) {
        errors.push({
          code: 'DATE_RANGE_INVERTED',
          message: `Start date (${input.dateRange.start}) must be before end date (${input.dateRange.end}).`,
          fix: 'Swap the start and end dates, or correct the date values.',
        });
      }

      if (endDate > now) {
        warnings.push({
          code: 'FUTURE_END_DATE',
          message: `End date is in the future (${input.dateRange.end}). Analysis will only include data up to now.`,
          severity: 'info',
        });
      }

      const daySpan = Math.ceil((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));

      if (daySpan > LIMITS.MAX_DATE_RANGE_DAYS) {
        warnings.push({
          code: 'WIDE_DATE_RANGE',
          message:
            `Date range spans ${daySpan} days. Ranges over ${LIMITS.MAX_DATE_RANGE_DAYS} days may ` +
            `result in high API call volume and slower analysis. Consider narrowing to the most recent ` +
            `${LIMITS.MAX_DATE_RANGE_DAYS} days for actionable intent signals.`,
          severity: 'warning',
        });
      }

      if (daySpan < LIMITS.MIN_DATE_RANGE_DAYS) {
        warnings.push({
          code: 'NARROW_DATE_RANGE',
          message:
            `Date range spans only ${daySpan} day(s). Intent analysis is most reliable with at least ` +
            `${LIMITS.MIN_DATE_RANGE_DAYS} days of data. Return visitor and frequency signals may be ` +
            `unreliable with such a short observation window.`,
          severity: 'warning',
        });
      }
    }

    // ── Check 2: Validate intent signal keys ────────────────────────
    const allSignalKeys = new Set(Object.keys(INTENT_SIGNALS));
    for (const signal of input.intentSignals) {
      if (!allSignalKeys.has(signal)) {
        errors.push({
          code: 'UNKNOWN_INTENT_SIGNAL',
          message: `Signal key "${signal}" is not recognized.`,
          fix: `Available signals: ${[...allSignalKeys].join(', ')}. Check for typos.`,
        });
      }
    }

    // ── Check 3: Validate custom URL patterns compile ───────────────
    if (input.customUrlPatterns) {
      for (const pattern of input.customUrlPatterns) {
        try {
          new RegExp(pattern.pattern);
        } catch (e) {
          errors.push({
            code: 'INVALID_URL_PATTERN_REGEX',
            message: `Custom URL pattern "${pattern.name}" has invalid regex: ${pattern.pattern}`,
            fix: `Fix the regex syntax. Error: ${e instanceof Error ? e.message : String(e)}`,
          });
        }
      }
    }

    // ── Check 4: Validate segment thresholds are ordered ────────────
    if (input.segmentThresholds) {
      const { hot, warm, cool } = input.segmentThresholds;
      if (hot <= warm || warm <= cool) {
        errors.push({
          code: 'SEGMENT_THRESHOLDS_UNORDERED',
          message: `Segment thresholds must be strictly descending: hot (${hot}) > warm (${warm}) > cool (${cool}).`,
          fix: 'Ensure hot > warm > cool. Example: hot=75, warm=50, cool=25.',
        });
      }
    }

    // ── Check 5: Validate signal weight overrides reference real signals ─
    if (input.signalWeightOverrides) {
      for (const override of input.signalWeightOverrides) {
        if (!allSignalKeys.has(override.signal)) {
          warnings.push({
            code: 'UNKNOWN_WEIGHT_OVERRIDE',
            message: `Weight override references unknown signal "${override.signal}". It will be ignored.`,
            severity: 'warning',
          });
        }
      }
    }

    // ── Check 6: Verify analytics API access ────────────────────────
    try {
      requestCount++;
      const testResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/events/v3/events/search',
          body: {
            filters: [
              { propertyName: 'hs_event_type', operator: 'EQ', value: 'PAGE_VIEW' },
            ],
            limit: 1,
          },
        }),
      );
      const testData = await (testResp as Response).json() as { results?: unknown[]; status?: string; message?: string };

      if (testData.status === 'error' || testData.message) {
        errors.push({
          code: 'ANALYTICS_API_ACCESS_DENIED',
          message: `Events API returned an error: ${testData.message || 'Unknown error'}`,
          fix:
            'Ensure your HubSpot private app has the "analytics.read" scope and your portal has ' +
            'Marketing Hub Professional or Enterprise. The Events API requires these permissions.',
        });
      } else if (!testData.results || testData.results.length === 0) {
        warnings.push({
          code: 'NO_PAGE_VIEW_EVENTS',
          message:
            'No page-view events found in the portal. This could mean the HubSpot tracking code ' +
            'is not installed, or no visitors have been tracked yet.',
          severity: 'critical',
        });
      }
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (errMsg.includes('403') || errMsg.includes('401')) {
        errors.push({
          code: 'ANALYTICS_SCOPE_MISSING',
          message: 'Cannot access the Events API — authentication or scope error.',
          fix:
            'Verify your private app token includes the "analytics.read" scope. ' +
            'Go to Settings > Integrations > Private Apps and check the scopes. ' +
            'Marketing Hub Professional or Enterprise is required.',
        });
      } else {
        warnings.push({
          code: 'ANALYTICS_PREFLIGHT_FAILED',
          message: `Could not verify Events API access: ${errMsg}. Proceeding anyway.`,
          severity: 'warning',
        });
      }
    }

    // ── Check 7: Best-practice warnings ─────────────────────────────

    // 7a: Recommend enrichment
    if (!input.enrichWithCrm) {
      warnings.push({
        code: 'CRM_ENRICHMENT_DISABLED',
        message:
          'CRM enrichment is disabled. Visitor data will lack company names, deal stages, and ' +
          'lifecycle stages. Enable enrichWithCrm for a complete intent picture.',
        severity: 'info',
      });
    }

    // 7b: Negative-only signals
    const activeSignals = input.intentSignals.filter((s) => INTENT_SIGNALS[s]);
    const allNegative = activeSignals.every((s) => (INTENT_SIGNALS[s]?.weight ?? 0) <= 0);
    if (activeSignals.length > 0 && allNegative) {
      warnings.push({
        code: 'ONLY_NEGATIVE_SIGNALS',
        message:
          'All selected intent signals have zero or negative weight. No visitors will score positively. ' +
          'Include at least one positive signal (e.g., pricing_page, demo_request).',
        severity: 'critical',
      });
    }

    // 7c: Observation window recommendation
    const daySpan = Math.ceil(
      (new Date(input.dateRange.end).getTime() - new Date(input.dateRange.start).getTime()) / (1000 * 60 * 60 * 24),
    );
    if (!isNaN(daySpan) && daySpan >= 7 && daySpan <= 14) {
      // This is actually a good range — no warning needed
    } else if (!isNaN(daySpan) && daySpan > 14) {
      warnings.push({
        code: 'OPTIMAL_WINDOW_SUGGESTION',
        message:
          'For most B2B intent analysis, a 7–14 day observation window provides the best signal-to-noise ' +
          'ratio. Longer windows dilute recency and may include stale data.',
        severity: 'info',
      });
    }

    // ── Resource estimate ───────────────────────────────────────────
    const estimatedPages = Math.min(
      LIMITS.MAX_PAGINATION_PAGES,
      Math.ceil(daySpan * 100 / LIMITS.MAX_EVENTS_PER_PAGE),
    );
    const estimatedApiCalls = estimatedPages + (input.enrichWithCrm ? 5 : 0) + 1; // +1 for preflight
    const resourceEstimate = {
      estimatedApiCalls,
      estimatedEventVolume: `~${estimatedPages * LIMITS.MAX_EVENTS_PER_PAGE} events (${daySpan} days)`,
      estimatedProcessingTimeMs: estimatedApiCalls * 200, // ~200ms per API call average
    };

    return { errors, warnings, resourceEstimate, requestCount };
  }

  // ─── Event Fetching ──────────────────────────────────────────────────────

  /**
   * Fetches page-view events from the HubSpot Events API with pagination.
   * Respects the MAX_PAGINATION_PAGES safety cap to prevent runaway API usage.
   */
  private async fetchPageViewEvents(
    input: In,
    ctx: SkillContext,
  ): Promise<{ events: Array<Record<string, unknown>>; fetchRequestCount: number }> {
    const allEvents: Array<Record<string, unknown>> = [];
    let after: string | undefined;
    let fetchRequestCount = 0;
    let pageCount = 0;

    while (pageCount < LIMITS.MAX_PAGINATION_PAGES) {
      fetchRequestCount++;
      const body: Record<string, unknown> = {
        filters: [
          { propertyName: 'hs_event_type', operator: 'EQ', value: 'PAGE_VIEW' },
          { propertyName: 'hs_timestamp', operator: 'GTE', value: input.dateRange.start },
          { propertyName: 'hs_timestamp', operator: 'LTE', value: input.dateRange.end },
        ],
        limit: LIMITS.MAX_EVENTS_PER_PAGE,
      };

      if (after) {
        body.after = after;
      }

      const resp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/events/v3/events/search',
          body,
        }),
      );

      const data = await (resp as Response).json() as {
        results?: Array<Record<string, unknown>>;
        paging?: { next?: { after?: string } };
      };

      if (data.results && data.results.length > 0) {
        allEvents.push(...data.results);
      }

      // Check for next page
      after = data.paging?.next?.after;
      if (!after || !data.results || data.results.length < LIMITS.MAX_EVENTS_PER_PAGE) {
        break; // No more pages
      }

      // Safety cap on total events to prevent memory issues
      if (allEvents.length >= LIMITS.MAX_VISITOR_PROCESSING_CAP * 10) {
        break;
      }

      pageCount++;
    }

    return { events: allEvents, fetchRequestCount };
  }

  // ─── Visitor Aggregation ────────────────────────────────────────────────

  /**
   * Groups raw page-view events into per-visitor aggregates, computing
   * session counts, page depth, time ranges, and session duration estimates.
   */
  private aggregateVisitorData(
    events: Array<Record<string, unknown>>,
    input: In,
  ): Map<string, VisitorAggregate> {
    const visitorMap = new Map<string, VisitorAggregate>();

    for (const event of events) {
      const visitorId = (event.objectId as string) || (event.utk as string) || 'anonymous';

      // Skip anonymous visitors if not requested
      if (!input.includeAnonymous && visitorId === 'anonymous') continue;

      const pageUrl = (event.hs_page_url as string) || (event.hs_url as string) || '';
      const timestamp = event.hs_timestamp
        ? new Date(event.hs_timestamp as string).getTime()
        : Date.now();
      const sessionId = (event.hs_session_id as string) || `session_${timestamp}`;

      let visitor = visitorMap.get(visitorId);
      if (!visitor) {
        visitor = {
          visitorId,
          contactId: (event.objectId as string) || null,
          email: (event.email as string) || null,
          pages: [],
          uniqueUrls: new Set(),
          sessionIds: new Set(),
          sessionCount: 0,
          totalPageViews: 0,
          firstSeenTs: timestamp,
          lastSeenTs: timestamp,
          avgSessionDurationMs: 0,
          sessionBounds: new Map(),
        };
        visitorMap.set(visitorId, visitor);
      }

      // Accumulate page data
      visitor.pages.push({ url: pageUrl, timestamp, sessionId });
      visitor.uniqueUrls.add(pageUrl);
      visitor.sessionIds.add(sessionId);
      visitor.totalPageViews++;

      // Track time range
      if (timestamp < visitor.firstSeenTs) visitor.firstSeenTs = timestamp;
      if (timestamp > visitor.lastSeenTs) visitor.lastSeenTs = timestamp;

      // Track session bounds for duration estimation
      const bounds = visitor.sessionBounds.get(sessionId);
      if (bounds) {
        if (timestamp < bounds.start) bounds.start = timestamp;
        if (timestamp > bounds.end) bounds.end = timestamp;
      } else {
        visitor.sessionBounds.set(sessionId, { start: timestamp, end: timestamp });
      }
    }

    // Finalize aggregates
    for (const [, visitor] of visitorMap) {
      visitor.sessionCount = visitor.sessionIds.size;

      // Compute average session duration from session bounds
      let totalDuration = 0;
      let sessionsWithDuration = 0;
      for (const [, bounds] of visitor.sessionBounds) {
        const duration = bounds.end - bounds.start;
        if (duration > 0) {
          totalDuration += duration;
          sessionsWithDuration++;
        }
      }
      visitor.avgSessionDurationMs = sessionsWithDuration > 0
        ? totalDuration / sessionsWithDuration
        : 0;
    }

    return visitorMap;
  }

  // ─── Scoring Engine ─────────────────────────────────────────────────────

  /**
   * Scores a single visitor by evaluating all active intent signals.
   *
   * Each signal's weight is modified by a recency decay function:
   *   effectiveWeight = baseWeight * 2^(-daysSinceSignal / halfLife)
   *
   * This ensures recent signals carry more weight than older ones,
   * reflecting the reality that buying intent decays over time.
   */
  private scoreVisitor(
    visitor: VisitorAggregate,
    effectiveWeights: Map<string, number>,
    config: ScoringConfig,
    now: number,
    input: In,
  ): {
    signals: Array<{
      signal: string;
      name: string;
      category: string;
      weight: number;
      recencyMultiplier: number;
      effectiveWeight: number;
      evidence: string;
    }>;
    rawScore: number;
  } {
    const signals: Array<{
      signal: string; name: string; category: string; weight: number;
      recencyMultiplier: number; effectiveWeight: number; evidence: string;
    }> = [];
    let rawScore = 0;

    // Evaluate built-in signals
    for (const signalKey of input.intentSignals) {
      const signalDef = INTENT_SIGNALS[signalKey];
      if (!signalDef) continue;

      const baseWeight = effectiveWeights.get(signalKey) ?? signalDef.weight;
      let detected = false;
      let evidence = '';

      // Check URL patterns
      if (signalDef.urlPatterns.length > 0) {
        for (const page of visitor.pages) {
          for (const pattern of signalDef.urlPatterns) {
            if (pattern.test(page.url)) {
              detected = true;
              evidence = page.url;
              break;
            }
          }
          if (detected) break;
        }
      }

      // Check behavioral detection
      if (!detected && signalDef.detect) {
        detected = signalDef.detect(visitor, config);
        if (detected) {
          evidence = this.buildBehavioralEvidence(signalKey, visitor);
        }
      }

      if (detected) {
        // Apply recency decay based on last visit timestamp
        const daysSince = (now - visitor.lastSeenTs) / (1000 * 60 * 60 * 24);
        const recencyMultiplier = Math.pow(2, -daysSince / config.recencyHalfLifeDays);
        const effectiveWeight = Math.round(baseWeight * recencyMultiplier * 100) / 100;

        signals.push({
          signal: signalKey,
          name: signalDef.name,
          category: signalDef.category,
          weight: baseWeight,
          recencyMultiplier: Math.round(recencyMultiplier * 1000) / 1000,
          effectiveWeight,
          evidence,
        });
        rawScore += effectiveWeight;
      }
    }

    // Evaluate custom URL patterns
    if (input.customUrlPatterns) {
      for (const custom of input.customUrlPatterns) {
        let regex: RegExp;
        try {
          regex = new RegExp(custom.pattern, 'i');
        } catch {
          continue; // Invalid regex — already warned in preflight
        }

        for (const page of visitor.pages) {
          if (regex.test(page.url)) {
            const daysSince = (now - visitor.lastSeenTs) / (1000 * 60 * 60 * 24);
            const recencyMultiplier = Math.pow(2, -daysSince / config.recencyHalfLifeDays);
            const effectiveWeight = Math.round(custom.weight * recencyMultiplier * 100) / 100;

            signals.push({
              signal: `custom:${custom.name}`,
              name: custom.name,
              category: 'page_type',
              weight: custom.weight,
              recencyMultiplier: Math.round(recencyMultiplier * 1000) / 1000,
              effectiveWeight,
              evidence: page.url,
            });
            rawScore += effectiveWeight;
            break; // Count custom pattern once per visitor
          }
        }
      }
    }

    // Bonus: engagement depth multiplier (non-linear reward for deep engagement)
    if (visitor.totalPageViews >= config.highPageDepthThreshold * 2) {
      const depthBonus = Math.min(15, Math.floor(visitor.totalPageViews / config.highPageDepthThreshold) * 3);
      rawScore += depthBonus;
    }

    // Bonus: frequency multiplier (returning visitors are more valuable)
    if (visitor.sessionCount >= 4) {
      rawScore += Math.min(10, (visitor.sessionCount - 3) * 3);
    }

    return { signals, rawScore: Math.max(0, rawScore) };
  }

  /**
   * Builds a human-readable evidence string for behavioral signals
   * (those not detected via URL pattern matching).
   */
  private buildBehavioralEvidence(signalKey: string, visitor: VisitorAggregate): string {
    switch (signalKey) {
      case 'multiple_sessions':
        return `${visitor.sessionCount} sessions detected`;
      case 'return_visitor':
        return `${visitor.sessionCount} return visits over ${Math.round(
          (visitor.lastSeenTs - visitor.firstSeenTs) / (1000 * 60 * 60 * 24),
        )} days`;
      case 'high_page_depth':
        return `${visitor.totalPageViews} page views across ${visitor.uniqueUrls.size} unique pages`;
      case 'long_session_duration':
        return `Average session: ${Math.round(visitor.avgSessionDurationMs / 60000)} minutes`;
      default:
        return `Behavioral pattern detected: ${signalKey}`;
    }
  }

  // ─── Segment Assignment ─────────────────────────────────────────────────

  /**
   * Assigns a visitor to a segment based on their normalized score.
   */
  private assignSegment(score: number, segments: SegmentDefinition[]): SegmentDefinition {
    for (const segment of segments) {
      if (score >= segment.minScore && score <= segment.maxScore) {
        return segment;
      }
    }
    // Fallback to Cold (should never happen with proper thresholds)
    return segments[segments.length - 1];
  }

  // ─── CRM Enrichment ────────────────────────────────────────────────────

  /**
   * Cross-references scored visitors with HubSpot CRM data to enrich
   * profiles with company names, lifecycle stages, and deal information.
   *
   * Uses batch APIs to minimize API call count.
   */
  private async enrichWithCrmData(
    scoredVisitors: Array<{
      aggregate: VisitorAggregate;
      score: number;
      rawScore: number;
      segment: SegmentDefinition;
      signals: Array<Record<string, unknown>>;
    }>,
    ctx: SkillContext,
  ): Promise<CrmEnrichmentResult> {
    const contactMap = new Map<string, ContactEnrichment>();
    const companyMap = new Map<string, CompanyEnrichment>();
    const dealMap = new Map<string, DealEnrichment>();
    let requestCount = 0;

    // Collect unique contact IDs (filter nulls and anonymous)
    const contactIds = [
      ...new Set(
        scoredVisitors
          .map((v) => v.aggregate.contactId)
          .filter((id): id is string => id !== null && id !== 'anonymous'),
      ),
    ];

    if (contactIds.length === 0) {
      return { contactMap, companyMap, dealMap, requestCount };
    }

    // ── Batch-fetch contact details ──────────────────────────────────
    const contactBatches = this.chunkArray(contactIds, LIMITS.MAX_BATCH_SIZE);
    for (const batch of contactBatches) {
      try {
        requestCount++;
        const contactsResp = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.crm.contacts.batchApi.read({
            inputs: batch.map((id) => ({ id })),
            properties: [
              'email', 'firstname', 'lastname', 'company',
              'lifecyclestage', 'hs_analytics_source',
              'associatedcompanyid', 'hs_lead_status',
            ],
            propertiesWithHistory: [],
          }),
        );

        for (const contact of contactsResp.results) {
          contactMap.set(contact.id, {
            email: contact.properties.email || null,
            firstName: contact.properties.firstname || null,
            lastName: contact.properties.lastname || null,
            company: contact.properties.company || null,
            lifecycleStage: contact.properties.lifecyclestage || null,
            source: contact.properties.hs_analytics_source || null,
            associatedCompanyId: contact.properties.associatedcompanyid || null,
            leadStatus: contact.properties.hs_lead_status || null,
          });
        }
      } catch {
        // Batch read may partially fail — continue with available data
      }
    }

    // ── Batch-fetch associated company details ───────────────────────
    const companyIds = [
      ...new Set(
        [...contactMap.values()]
          .map((c) => c.associatedCompanyId)
          .filter((id): id is string => id !== null),
      ),
    ];

    if (companyIds.length > 0) {
      const companyBatches = this.chunkArray(companyIds, LIMITS.MAX_COMPANY_BATCH_SIZE);
      for (const batch of companyBatches) {
        try {
          requestCount++;
          const companiesResp = await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.crm.companies.batchApi.read({
              inputs: batch.map((id) => ({ id })),
              properties: [
                'name', 'domain', 'industry', 'numberofemployees',
                'city', 'state', 'country', 'lifecyclestage',
                'hs_num_open_deals',
              ],
              propertiesWithHistory: [],
            }),
          );

          for (const company of companiesResp.results) {
            companyMap.set(company.id, {
              name: company.properties.name || 'Unknown',
              domain: company.properties.domain || '',
              industry: company.properties.industry || null,
              employeeCount: company.properties.numberofemployees || null,
              country: company.properties.country || null,
              lifecycleStage: company.properties.lifecyclestage || null,
              hasOpenDeals: parseInt(company.properties.hs_num_open_deals || '0', 10) > 0,
            });
          }
        } catch {
          // Continue with available data
        }
      }
    }

    // ── Fetch deal info for contacts with associated companies ───────
    // We use a search to find open deals associated with enriched contacts
    if (contactIds.length > 0 && contactIds.length <= 50) {
      try {
        requestCount++;
        const dealsResp = await ctx.rateLimiter.add(() =>
          ctx.hubspotClient.apiRequest({
            method: 'POST',
            path: '/crm/v3/objects/deals/search',
            body: {
              filterGroups: [{
                filters: [{
                  propertyName: 'hs_is_closed',
                  operator: 'EQ',
                  value: 'false',
                }],
              }],
              properties: ['dealname', 'dealstage', 'amount', 'closedate', 'hs_object_id'],
              limit: 100,
              associations: ['contacts'],
            },
          }),
        );

        const dealsData = await (dealsResp as Response).json() as {
          results?: Array<{
            id: string;
            properties: Record<string, string>;
            associations?: { contacts?: { results?: Array<{ id: string }> } };
          }>;
        };

        if (dealsData.results) {
          for (const deal of dealsData.results) {
            const associatedContactIds = deal.associations?.contacts?.results?.map((r) => r.id) || [];
            for (const contactId of associatedContactIds) {
              if (contactIds.includes(contactId)) {
                dealMap.set(contactId, {
                  dealName: deal.properties.dealname || '',
                  dealStage: deal.properties.dealstage || '',
                  amount: deal.properties.amount || null,
                  closeDate: deal.properties.closedate || null,
                });
              }
            }
          }
        }
      } catch {
        // Deal enrichment is nice-to-have — continue without it
      }
    }

    return { contactMap, companyMap, dealMap, requestCount };
  }

  // ─── Company Filters ────────────────────────────────────────────────────

  /**
   * Applies company-level filters (industry, size, country) to scored visitors.
   * Visitors with no company data pass through if includeAnonymous is true.
   */
  private applyCompanyFilters(
    scoredVisitors: Array<{
      aggregate: VisitorAggregate;
      score: number;
      rawScore: number;
      segment: SegmentDefinition;
      signals: Array<Record<string, unknown>>;
    }>,
    crmData: CrmEnrichmentResult,
    input: In,
  ): typeof scoredVisitors {
    if (!input.companyFilters) return scoredVisitors;

    const filters = input.companyFilters;

    return scoredVisitors.filter((v) => {
      const contact = crmData.contactMap.get(v.aggregate.contactId || '');
      if (!contact?.associatedCompanyId) {
        // No company data — include if anonymous visitors are allowed
        return input.includeAnonymous;
      }

      const company = crmData.companyMap.get(contact.associatedCompanyId);
      if (!company) return input.includeAnonymous;

      // Employee count filters
      const empCount = company.employeeCount ? parseInt(company.employeeCount, 10) : null;
      if (filters.minEmployees && (empCount === null || empCount < filters.minEmployees)) return false;
      if (filters.maxEmployees && (empCount === null || empCount > filters.maxEmployees)) return false;

      // Industry inclusion filter
      if (filters.industries && filters.industries.length > 0) {
        if (!company.industry || !filters.industries.some(
          (ind) => company.industry!.toLowerCase().includes(ind.toLowerCase()),
        )) return false;
      }

      // Industry exclusion filter
      if (filters.excludeIndustries && filters.excludeIndustries.length > 0) {
        if (company.industry && filters.excludeIndustries.some(
          (ind) => company.industry!.toLowerCase().includes(ind.toLowerCase()),
        )) return false;
      }

      // Country filter
      if (filters.countries && filters.countries.length > 0) {
        if (!company.country || !filters.countries.some(
          (c) => company.country!.toLowerCase() === c.toLowerCase(),
        )) return false;
      }

      return true;
    });
  }

  // ─── Output Builder ─────────────────────────────────────────────────────

  /**
   * Constructs the full output object with segment distribution,
   * individual visitor scores, company summaries, trends, and recommendations.
   */
  private buildOutput(
    input: In,
    totalEvents: number,
    totalVisitors: number,
    scoredVisitors: Array<{
      aggregate: VisitorAggregate;
      score: number;
      rawScore: number;
      segment: SegmentDefinition;
      signals: Array<{
        signal: string; name: string; category: string; weight: number;
        recencyMultiplier: number; effectiveWeight: number; evidence: string;
      }>;
    }>,
    segments: SegmentDefinition[],
    crmData: CrmEnrichmentResult,
    preflight: PreflightResult,
    totalRequests: number,
  ): Out {
    const now = Date.now();

    // ── Build visitor records ────────────────────────────────────────
    const visitors: Out['visitors'] = scoredVisitors.slice(0, input.limit).map((sv) => {
      const contact = crmData.contactMap.get(sv.aggregate.contactId || '');
      const companyId = contact?.associatedCompanyId;
      const company = companyId ? crmData.companyMap.get(companyId) : undefined;
      const deal = crmData.dealMap.get(sv.aggregate.contactId || '');

      return {
        visitorId: sv.aggregate.visitorId,
        contactId: sv.aggregate.contactId,
        email: contact?.email || sv.aggregate.email,
        companyName: company?.name || contact?.company || null,
        companyDomain: company?.domain || null,
        lifecycleStage: contact?.lifecycleStage || null,
        dealStage: deal?.dealStage || null,
        intentScore: sv.score,
        rawScore: sv.rawScore,
        segment: sv.segment.name,
        detectedSignals: sv.signals,
        pageViews: sv.aggregate.totalPageViews,
        uniquePages: sv.aggregate.uniqueUrls.size,
        sessions: sv.aggregate.sessionCount,
        avgSessionDurationMinutes: Math.round(sv.aggregate.avgSessionDurationMs / 60000 * 10) / 10,
        firstSeen: new Date(sv.aggregate.firstSeenTs).toISOString(),
        lastSeen: new Date(sv.aggregate.lastSeenTs).toISOString(),
        daysSinceLastVisit: Math.round((now - sv.aggregate.lastSeenTs) / (1000 * 60 * 60 * 24)),
        topPages: [...sv.aggregate.uniqueUrls].slice(0, 10),
      };
    });

    // ── Build segment distribution ──────────────────────────────────
    const segmentDistribution: Out['segmentDistribution'] = segments.map((seg) => {
      const inSegment = scoredVisitors.filter((v) => v.segment.name === seg.name);
      const signalFrequency = new Map<string, number>();
      for (const v of inSegment) {
        for (const s of v.signals) {
          signalFrequency.set(s.name, (signalFrequency.get(s.name) || 0) + 1);
        }
      }
      const topSignals = [...signalFrequency.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name]) => name);

      return {
        segment: seg.name,
        count: inSegment.length,
        percentage: scoredVisitors.length > 0
          ? Math.round((inSegment.length / scoredVisitors.length) * 1000) / 10
          : 0,
        avgScore: inSegment.length > 0
          ? Math.round(inSegment.reduce((sum, v) => sum + v.score, 0) / inSegment.length)
          : 0,
        avgPageViews: inSegment.length > 0
          ? Math.round(inSegment.reduce((sum, v) => sum + v.aggregate.totalPageViews, 0) / inSegment.length)
          : 0,
        avgSessions: inSegment.length > 0
          ? Math.round(inSegment.reduce((sum, v) => sum + v.aggregate.sessionCount, 0) / inSegment.length * 10) / 10
          : 0,
        topSignals,
        recommendedActions: seg.recommendedActions,
      };
    });

    // ── Build company summary ───────────────────────────────────────
    const companyGroups = new Map<string, {
      visitors: typeof scoredVisitors;
      company?: CompanyEnrichment;
      contactLifecycleStage?: string | null;
    }>();

    for (const sv of scoredVisitors) {
      const contact = crmData.contactMap.get(sv.aggregate.contactId || '');
      const companyId = contact?.associatedCompanyId;
      const company = companyId ? crmData.companyMap.get(companyId) : undefined;
      const companyName = company?.name || contact?.company || 'Anonymous';

      const existing = companyGroups.get(companyName);
      if (existing) {
        existing.visitors.push(sv);
      } else {
        companyGroups.set(companyName, {
          visitors: [sv],
          company,
          contactLifecycleStage: contact?.lifecycleStage,
        });
      }
    }

    const companySummary: Out['companySummary'] = [...companyGroups.entries()]
      .map(([name, data]) => {
        const scores = data.visitors.map((v) => v.score);
        const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
        const maxScore = Math.max(...scores);
        const topSeg = this.assignSegment(
          maxScore, segments,
        );
        const signalFreq = new Map<string, number>();
        for (const v of data.visitors) {
          for (const s of v.signals) {
            signalFreq.set(s.name, (signalFreq.get(s.name) || 0) + 1);
          }
        }

        return {
          companyName: name,
          domain: data.company?.domain || '',
          visitorCount: data.visitors.length,
          avgIntentScore: avgScore,
          maxIntentScore: maxScore,
          topSegment: topSeg.name,
          industry: data.company?.industry || null,
          employeeCount: data.company?.employeeCount || null,
          lifecycleStage: data.company?.lifecycleStage || data.contactLifecycleStage || null,
          activeDeal: data.company?.hasOpenDeals || false,
          topSignals: [...signalFreq.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([name]) => name),
        };
      })
      .sort((a, b) => b.maxIntentScore - a.maxIntentScore)
      .slice(0, 50);

    // ── Build daily trends ──────────────────────────────────────────
    const trends: Out['trends'] = this.buildDailyTrends(scoredVisitors, segments);

    // ── Build recommendations ───────────────────────────────────────
    const recommendations = this.generateRecommendations(
      scoredVisitors, segmentDistribution, companySummary, input,
    );

    // ── Build list creation suggestions ─────────────────────────────
    const listCreationSuggestions = this.generateListSuggestions(segmentDistribution, scoredVisitors);

    // ── Resource impact ─────────────────────────────────────────────
    const resourceImpact: Out['resourceImpact'] = {
      estimatedApiCalls: totalRequests,
      eventsFetched: totalEvents,
      visitorsProcessed: totalVisitors,
      companiesEnriched: crmData.companyMap.size,
      dataVolumeEstimate: `${totalEvents} events, ${totalVisitors} visitors, ${crmData.companyMap.size} companies`,
    };

    return {
      dryRun: false,
      summary: {
        dateRange: input.dateRange,
        totalEventsAnalyzed: totalEvents,
        totalUniqueVisitors: totalVisitors,
        qualifiedVisitors: scoredVisitors.length,
        scoredVisitors: scoredVisitors.filter((v) => v.signals.length > 0).length,
      },
      segmentDistribution,
      visitors,
      companySummary,
      trends,
      recommendations,
      resourceImpact,
      warnings: preflight.warnings,
      listCreationSuggestions,
    };
  }

  // ─── Daily Trends ───────────────────────────────────────────────────────

  /**
   * Aggregates scored visitors into daily trend data points
   * based on their last-seen timestamp.
   */
  private buildDailyTrends(
    scoredVisitors: Array<{
      aggregate: VisitorAggregate;
      score: number;
      segment: SegmentDefinition;
    }>,
    segments: SegmentDefinition[],
  ): Out['trends'] {
    const dailyBuckets = new Map<string, {
      scores: number[];
      hotCount: number;
      warmCount: number;
    }>();

    for (const sv of scoredVisitors) {
      const dateKey = new Date(sv.aggregate.lastSeenTs).toISOString().split('T')[0];
      const bucket = dailyBuckets.get(dateKey) || { scores: [], hotCount: 0, warmCount: 0 };
      bucket.scores.push(sv.score);
      if (sv.segment.name === 'Hot') bucket.hotCount++;
      if (sv.segment.name === 'Warm') bucket.warmCount++;
      dailyBuckets.set(dateKey, bucket);
    }

    return [...dailyBuckets.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, data]) => ({
        date,
        visitors: data.scores.length,
        avgScore: Math.round(data.scores.reduce((a, b) => a + b, 0) / data.scores.length),
        hotCount: data.hotCount,
        warmCount: data.warmCount,
      }));
  }

  // ─── Recommendation Engine ──────────────────────────────────────────────

  /**
   * Generates actionable recommendations based on the analysis results.
   */
  private generateRecommendations(
    scoredVisitors: Array<{
      aggregate: VisitorAggregate;
      score: number;
      segment: SegmentDefinition;
      signals: Array<Record<string, unknown>>;
    }>,
    segmentDistribution: Out['segmentDistribution'],
    companySummary: Out['companySummary'],
    input: In,
  ): Out['recommendations'] {
    const recommendations: Out['recommendations'] = [];

    // Hot visitors with no CRM record
    const hotAnonymous = scoredVisitors.filter(
      (v) => v.segment.name === 'Hot' && !v.aggregate.contactId,
    );
    if (hotAnonymous.length > 0) {
      recommendations.push({
        priority: 'high',
        action: `${hotAnonymous.length} high-intent visitors have no CRM contact record. Install HubSpot Prospects tool or run IP-to-company resolution to identify them.`,
        reason: 'Anonymous high-intent traffic represents potential pipeline that cannot be actioned without identification.',
        affectedSegment: 'Hot',
      });
    }

    // Hot visitors — immediate outreach
    const hotSegment = segmentDistribution.find((s) => s.segment === 'Hot');
    if (hotSegment && hotSegment.count > 0) {
      recommendations.push({
        priority: 'high',
        action: `Create an active list for ${hotSegment.count} Hot-segment visitors and route to sales for immediate outreach.`,
        reason: 'Hot visitors show strong buying signals (pricing, demo pages) and should be contacted while intent is fresh.',
        affectedSegment: 'Hot',
      });
    }

    // Companies with multiple high-intent visitors
    const multiVisitorCompanies = companySummary.filter(
      (c) => c.visitorCount >= 3 && c.topSegment === 'Hot',
    );
    if (multiVisitorCompanies.length > 0) {
      recommendations.push({
        priority: 'high',
        action: `${multiVisitorCompanies.length} companies have 3+ high-intent visitors — indicating buying committee activity. Prioritize ABM outreach: ${multiVisitorCompanies.slice(0, 3).map((c) => c.companyName).join(', ')}.`,
        reason: 'Multiple stakeholders researching your product from the same company is a strong buying committee signal.',
      });
    }

    // Warm-to-Hot conversion opportunity
    const warmSegment = segmentDistribution.find((s) => s.segment === 'Warm');
    if (warmSegment && warmSegment.count > 5) {
      recommendations.push({
        priority: 'medium',
        action: `Enroll ${warmSegment.count} Warm-segment visitors in a mid-funnel nurture workflow with case studies and product demos.`,
        reason: 'Warm visitors are evaluating — targeted nurture content can accelerate them to Hot status.',
        affectedSegment: 'Warm',
      });
    }

    // Content gap analysis
    const topSignalsAcrossAll = new Map<string, number>();
    for (const v of scoredVisitors) {
      for (const s of v.signals) {
        const key = s.signal as string;
        topSignalsAcrossAll.set(key, (topSignalsAcrossAll.get(key) || 0) + 1);
      }
    }

    const hasComparisonSignal = topSignalsAcrossAll.has('comparison_page');
    if (hasComparisonSignal) {
      recommendations.push({
        priority: 'medium',
        action: 'Significant traffic to comparison/alternatives pages detected. Ensure comparison content is up-to-date and includes strong differentiators.',
        reason: 'Visitors actively comparing you to competitors — strong content here can tip the decision.',
      });
    }

    // Low data volume warning
    if (scoredVisitors.length < 10) {
      recommendations.push({
        priority: 'low',
        action: 'Very few visitors scored. Consider widening the date range or lowering the minPageViews threshold for a broader analysis.',
        reason: 'Small sample sizes reduce the reliability of intent scoring and segment analysis.',
      });
    }

    // Retargeting suggestion
    const coolSegment = segmentDistribution.find((s) => s.segment === 'Cool');
    if (coolSegment && coolSegment.count > 20) {
      recommendations.push({
        priority: 'low',
        action: `Add ${coolSegment.count} Cool-segment visitors to a retargeting audience for educational content ads.`,
        reason: 'Cool visitors showed some interest — sustained awareness through ads can pull them back.',
        affectedSegment: 'Cool',
      });
    }

    return recommendations.sort((a, b) => {
      const order = { high: 0, medium: 1, low: 2 };
      return order[a.priority] - order[b.priority];
    });
  }

  // ─── List Creation Suggestions ──────────────────────────────────────────

  /**
   * Generates suggested HubSpot active/static lists based on analysis results.
   */
  private generateListSuggestions(
    segmentDistribution: Out['segmentDistribution'],
    scoredVisitors: Array<{
      aggregate: VisitorAggregate;
      score: number;
      segment: SegmentDefinition;
    }>,
  ): Out['listCreationSuggestions'] {
    const suggestions: Out['listCreationSuggestions'] = [];
    const hotCount = segmentDistribution.find((s) => s.segment === 'Hot')?.count || 0;
    const warmCount = segmentDistribution.find((s) => s.segment === 'Warm')?.count || 0;

    if (hotCount > 0) {
      suggestions.push({
        name: 'High-Intent Website Visitors — Hot',
        description: 'Visitors with intent score >= 75, showing pricing/demo page visits and return behavior.',
        filterCriteria: 'Contact property "hs_analytics_num_page_views" >= 2 AND last page URL contains "pricing" OR "demo"',
        estimatedSize: hotCount,
        useCase: 'Route to sales for immediate outreach. Use as enrollment trigger for high-intent workflow.',
      });
    }

    if (warmCount > 0) {
      suggestions.push({
        name: 'Mid-Funnel Evaluators — Warm',
        description: 'Visitors with intent score 50–74, actively researching product and features.',
        filterCriteria: 'Contact property "hs_analytics_num_page_views" >= 3 AND "hs_analytics_num_visits" >= 2',
        estimatedSize: warmCount,
        useCase: 'Enroll in nurture workflow with case studies, product demos, and ROI calculators.',
      });
    }

    const returnVisitors = scoredVisitors.filter((v) => v.aggregate.sessionCount >= 3).length;
    if (returnVisitors > 0) {
      suggestions.push({
        name: 'Frequent Return Visitors',
        description: 'Visitors with 3+ sessions indicating sustained interest.',
        filterCriteria: 'Contact property "hs_analytics_num_visits" >= 3',
        estimatedSize: returnVisitors,
        useCase: 'Personalized outreach based on pages viewed. Good candidates for chatbot engagement.',
      });
    }

    const recentHot = scoredVisitors.filter((v) => {
      const daysSince = (Date.now() - v.aggregate.lastSeenTs) / (1000 * 60 * 60 * 24);
      return v.segment.name === 'Hot' && daysSince <= 3;
    }).length;
    if (recentHot > 0) {
      suggestions.push({
        name: 'Hot Visitors — Last 72 Hours',
        description: 'High-intent visitors active in the last 3 days. Time-sensitive outreach list.',
        filterCriteria: 'Intent score >= 75 AND last seen within 72 hours',
        estimatedSize: recentHot,
        useCase: 'Urgent sales follow-up. Trigger real-time Slack notification to assigned rep.',
      });
    }

    return suggestions;
  }

  // ─── Dry-Run Output Builder ─────────────────────────────────────────────

  /**
   * Constructs a dry-run output that shows what WOULD happen
   * without making any analytics API calls.
   */
  private buildDryRunOutput(input: In, preflight: PreflightResult): Out {
    const segments = this.buildSegmentDefinitions(input);

    return {
      dryRun: true,
      summary: {
        dateRange: input.dateRange,
        totalEventsAnalyzed: 0,
        totalUniqueVisitors: 0,
        qualifiedVisitors: 0,
        scoredVisitors: 0,
      },
      segmentDistribution: segments.map((s) => ({
        segment: s.name,
        count: 0,
        percentage: 0,
        avgScore: 0,
        avgPageViews: 0,
        avgSessions: 0,
        topSignals: [],
        recommendedActions: s.recommendedActions,
      })),
      visitors: [],
      companySummary: [],
      trends: [],
      recommendations: [{
        priority: 'medium' as const,
        action: 'This is a dry run. Re-run with dryRun: false to execute the full analysis.',
        reason: `Pre-flight checks passed with ${preflight.warnings.length} warning(s). Estimated ${preflight.resourceEstimate.estimatedApiCalls} API calls needed.`,
      }],
      resourceImpact: {
        estimatedApiCalls: preflight.resourceEstimate.estimatedApiCalls,
        eventsFetched: 0,
        visitorsProcessed: 0,
        companiesEnriched: 0,
        dataVolumeEstimate: preflight.resourceEstimate.estimatedEventVolume,
      },
      warnings: preflight.warnings,
      listCreationSuggestions: [],
    };
  }

  // ─── Configuration Builders ─────────────────────────────────────────────

  /**
   * Builds the scoring configuration from input overrides,
   * falling back to defaults for unspecified values.
   */
  private buildScoringConfig(input: In): ScoringConfig {
    const overrides = input.scoringConfig;
    return {
      highPageDepthThreshold: overrides?.highPageDepthThreshold ?? DEFAULT_SCORING_CONFIG.highPageDepthThreshold,
      longSessionThresholdMs: overrides
        ? overrides.longSessionMinutes * 60 * 1000
        : DEFAULT_SCORING_CONFIG.longSessionThresholdMs,
      recencyHalfLifeDays: overrides?.recencyHalfLifeDays ?? DEFAULT_SCORING_CONFIG.recencyHalfLifeDays,
      maxRawScore: DEFAULT_SCORING_CONFIG.maxRawScore,
    };
  }

  /**
   * Builds the effective weight map by starting with defaults
   * and applying any user-specified overrides.
   */
  private buildEffectiveWeights(input: In): Map<string, number> {
    const weights = new Map<string, number>();

    // Start with defaults
    for (const [key, def] of Object.entries(INTENT_SIGNALS)) {
      weights.set(key, def.weight);
    }

    // Apply overrides
    if (input.signalWeightOverrides) {
      for (const override of input.signalWeightOverrides) {
        if (INTENT_SIGNALS[override.signal]) {
          weights.set(override.signal, override.weight);
        }
      }
    }

    return weights;
  }

  /**
   * Builds segment definitions from user-specified thresholds or defaults.
   */
  private buildSegmentDefinitions(input: In): SegmentDefinition[] {
    if (!input.segmentThresholds) return DEFAULT_SEGMENTS;

    const { hot, warm, cool } = input.segmentThresholds;
    return [
      { ...DEFAULT_SEGMENTS[0], minScore: hot, maxScore: 100 },
      { ...DEFAULT_SEGMENTS[1], minScore: warm, maxScore: hot - 1 },
      { ...DEFAULT_SEGMENTS[2], minScore: cool, maxScore: warm - 1 },
      { ...DEFAULT_SEGMENTS[3], minScore: 0, maxScore: cool - 1 },
    ];
  }

  // ─── Rich Error Context ─────────────────────────────────────────────────

  /**
   * Enriches raw HubSpot API error messages with human-readable context,
   * likely cause, and suggested fix — following the same pattern as
   * workflow_builder.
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
          `HubSpot API rate limit exceeded during intent analysis for ${input.dateRange.start} to ${input.dateRange.end}. ` +
          'The request was throttled — this is usually transient.\n\n' +
          'Fix: Retry in 10–15 seconds. If this persists, try narrowing the date range to reduce API call volume, ' +
          'or contact HubSpot support about your rate limit tier.',
        retryable: true,
      };
    }

    if (lower.includes('401') || lower.includes('unauthorized')) {
      return {
        code: 'AUTHENTICATION_FAILED',
        message:
          'HubSpot API returned 401 Unauthorized. The access token may be expired or missing required scopes.\n\n' +
          'Fix: Regenerate your HubSpot private app token and ensure it includes "analytics.read", ' +
          '"crm.objects.contacts.read", and "crm.objects.companies.read" scopes.',
        retryable: false,
      };
    }

    if (lower.includes('403') || lower.includes('forbidden')) {
      return {
        code: 'INSUFFICIENT_PERMISSIONS',
        message:
          'HubSpot API returned 403 Forbidden. Your portal may not have access to the Events API ' +
          '(requires Marketing Hub Professional or Enterprise), or the private app token lacks the required scopes.\n\n' +
          'Fix: Verify your HubSpot subscription includes Marketing Hub Professional/Enterprise, ' +
          'and that your private app has the "analytics.read" scope.',
        retryable: false,
      };
    }

    if (lower.includes('400') || lower.includes('bad request')) {
      return {
        code: 'INVALID_REQUEST',
        message:
          `HubSpot API returned 400 Bad Request during intent analysis: ${rawMessage}\n\n` +
          'Fix: Verify date range format (ISO 8601), check that intent signal filters are valid. ' +
          'Use dryRun mode to validate inputs before running the full analysis.',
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

    if (lower.includes('timeout') || lower.includes('econnreset') || lower.includes('socket hang up')) {
      return {
        code: 'NETWORK_ERROR',
        message:
          `Network error during intent analysis: ${rawMessage}\n\n` +
          'Fix: This is usually a transient network issue. Retry the request. If the date range is very large, ' +
          'try narrowing it to reduce the number of API calls.',
        retryable: true,
      };
    }

    // Generic fallback
    return {
      code: 'HUBSPOT_API_ERROR',
      message:
        `HubSpot API error during intent analysis (${input.dateRange.start} to ${input.dateRange.end}): ${rawMessage}\n\n` +
        'Fix: Review the full error message above. Use dryRun mode to validate inputs before running the analysis.',
      retryable: false,
    };
  }

  // ─── Utility Methods ────────────────────────────────────────────────────

  /**
   * Splits an array into chunks of the specified size.
   * Used for batch API calls that have per-request limits.
   */
  private chunkArray<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }
}

// ─── CRM Enrichment Types ────────────────────────────────────────────────────

interface ContactEnrichment {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  lifecycleStage: string | null;
  source: string | null;
  associatedCompanyId: string | null;
  leadStatus: string | null;
}

interface CompanyEnrichment {
  name: string;
  domain: string;
  industry: string | null;
  employeeCount: string | null;
  country: string | null;
  lifecycleStage: string | null;
  hasOpenDeals: boolean;
}

interface DealEnrichment {
  dealName: string;
  dealStage: string;
  amount: string | null;
  closeDate: string | null;
}

interface CrmEnrichmentResult {
  contactMap: Map<string, ContactEnrichment>;
  companyMap: Map<string, CompanyEnrichment>;
  dealMap: Map<string, DealEnrichment>;
  requestCount: number;
}

export default new IntentWebsiteVisitorsSkill();
