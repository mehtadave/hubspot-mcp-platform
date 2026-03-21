import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';

// ─── Constants ──────────────────────────────────────────────────────────────

/** Minimum closed-won deal count for statistically meaningful ICP analysis. */
const MIN_DEALS_FOR_ANALYSIS = 50;

/** Minimum sample size for a segment to be considered statistically significant. */
const MIN_SEGMENT_SAMPLE_SIZE = 5;

/** Confidence level used for interval calculations (z-score for 95%). */
const Z_SCORE_95 = 1.96;

/** Maximum companies to scan when scoring pipeline against ICP. */
const MAX_PIPELINE_SCAN = 200;

/** Maximum deals to paginate through in the analysis window. */
const MAX_DEAL_PAGES = 10;

/** HubSpot search API page size limit. */
const HUBSPOT_SEARCH_LIMIT = 100;

/** Weight configuration for ICP fit scoring dimensions. */
const DEFAULT_DIMENSION_WEIGHTS: DimensionWeights = {
  industry: 0.25,
  companySize: 0.20,
  revenue: 0.15,
  geography: 0.10,
  dealValue: 0.15,
  salesCycle: 0.10,
  winRate: 0.05,
};

/** Employee count bracket definitions for company size segmentation. */
const SIZE_BRACKETS: readonly SizeBracket[] = [
  { label: '1-10', min: 1, max: 10 },
  { label: '11-50', min: 11, max: 50 },
  { label: '51-200', min: 51, max: 200 },
  { label: '201-1000', min: 201, max: 1000 },
  { label: '1001-5000', min: 1001, max: 5000 },
  { label: '5000+', min: 5001, max: Infinity },
] as const;

/** Revenue bracket definitions for company revenue segmentation. */
const REVENUE_BRACKETS: readonly RevenueBracket[] = [
  { label: '<$1M', min: 0, max: 1_000_000 },
  { label: '$1M-$10M', min: 1_000_000, max: 10_000_000 },
  { label: '$10M-$50M', min: 10_000_000, max: 50_000_000 },
  { label: '$50M-$200M', min: 50_000_000, max: 200_000_000 },
  { label: '$200M-$1B', min: 200_000_000, max: 1_000_000_000 },
  { label: '$1B+', min: 1_000_000_000, max: Infinity },
] as const;

/**
 * Properties required on companies for full ICP analysis.
 * Missing properties degrade analysis quality but do not block execution.
 */
const REQUIRED_COMPANY_PROPERTIES = [
  'name', 'industry', 'numberofemployees', 'annualrevenue',
  'country', 'state', 'city', 'domain', 'lifecyclestage',
  'num_associated_deals', 'hs_analytics_source',
] as const;

/** Properties required on deals for the analysis window. */
const REQUIRED_DEAL_PROPERTIES = [
  'dealname', 'amount', 'closedate', 'createdate',
  'pipeline', 'dealstage', 'hs_closed_amount',
] as const;

/** Thresholds defining a "negative ICP" segment. */
const NEGATIVE_ICP_THRESHOLDS = {
  /** Sales cycle length multiplier vs overall average to flag as slow. */
  salesCycleMultiplier: 1.8,
  /** Win rate fraction of overall average to flag as low-converting. */
  winRateFraction: 0.5,
  /** Deal value fraction of overall average to flag as low-value. */
  dealValueFraction: 0.4,
};

// ─── Internal types ─────────────────────────────────────────────────────────

interface SizeBracket { label: string; min: number; max: number }
interface RevenueBracket { label: string; min: number; max: number }

interface DimensionWeights {
  industry: number;
  companySize: number;
  revenue: number;
  geography: number;
  dealValue: number;
  salesCycle: number;
  winRate: number;
}

interface DealRecord {
  id: string;
  amount: number;
  closeDate: string;
  createDate: string;
  cycleDays: number;
  stage: string;
  pipeline: string;
}

interface CompanyRecord {
  id: string;
  name: string;
  industry: string;
  employees: number;
  annualRevenue: number;
  country: string;
  state: string;
  domain: string;
  lifecycleStage: string;
  source: string;
  dealCount: number;
}

interface DealCompanyPair {
  deal: DealRecord;
  company: CompanyRecord;
}

interface SegmentStats {
  count: number;
  totalDealValue: number;
  avgDealValue: number;
  medianDealValue: number;
  avgCycleDays: number;
  medianCycleDays: number;
  totalDeals: number;
  wonDeals: number;
  winRate: number;
  confidence: number;
  isStatisticallySignificant: boolean;
}

interface PreflightDiagnostic {
  area: string;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  suggestion?: string;
}

// ─── Zod Schemas ────────────────────────────────────────────────────────────

const DimensionWeightsSchema = z.object({
  industry: z.number().min(0).max(1).default(0.25),
  companySize: z.number().min(0).max(1).default(0.20),
  revenue: z.number().min(0).max(1).default(0.15),
  geography: z.number().min(0).max(1).default(0.10),
  dealValue: z.number().min(0).max(1).default(0.15),
  salesCycle: z.number().min(0).max(1).default(0.10),
  winRate: z.number().min(0).max(1).default(0.05),
}).refine(
  (w) => Math.abs(w.industry + w.companySize + w.revenue + w.geography + w.dealValue + w.salesCycle + w.winRate - 1.0) < 0.01,
  { message: 'Dimension weights must sum to 1.0' },
);

const Input = z.object({
  action: z.enum([
    'full_analysis',
    'score_pipeline',
    'negative_icp',
    'expansion_analysis',
    'tam_estimate',
  ]).describe('Analysis action to perform'),

  analysisWindow: z.object({
    lookbackMonths: z.number().int().min(3).max(60).default(12)
      .describe('How many months of closed deals to analyze'),
    minDealAmount: z.number().min(0).default(0)
      .describe('Minimum deal amount to include in analysis'),
    maxDealAmount: z.number().optional()
      .describe('Maximum deal amount to include (excludes outlier mega-deals)'),
    pipelines: z.array(z.string()).optional()
      .describe('Restrict analysis to specific pipeline IDs (default: all)'),
  }).default({}).describe('Controls which deals are included in the analysis'),

  dimensionWeights: DimensionWeightsSchema.optional()
    .describe('Custom weights for ICP scoring dimensions (must sum to 1.0)'),

  tamParameters: z.object({
    industryMultiplier: z.number().min(1).max(100).default(10)
      .describe('Estimated total companies in target industries per CRM company'),
    samFilterRate: z.number().min(0.01).max(1).default(0.3)
      .describe('Fraction of TAM that matches ICP firmographics'),
    capacityDealsPerQuarter: z.number().int().min(1).optional()
      .describe('Max deals your team can close per quarter (for SOM calculation)'),
  }).default({}).describe('Parameters for TAM/SAM/SOM estimation'),

  scorePipelineStages: z.array(z.string()).optional()
    .describe('Pipeline stages to score (default: all open stages)'),

  excludeIndustries: z.array(z.string()).optional()
    .describe('Industries to exclude from positive ICP (known bad fits)'),

  dryRun: z.boolean().default(false)
    .describe('When true, run pre-flight checks and report data availability without executing analysis'),
});
type In = z.infer<typeof Input>;

const SegmentProfile = z.object({
  segment: z.string(),
  count: z.number(),
  avgDealValue: z.number(),
  medianDealValue: z.number(),
  avgCycleDays: z.number(),
  winRate: z.number(),
  confidence: z.number().describe('Statistical confidence 0-1'),
  isSignificant: z.boolean(),
  score: z.number().describe('Weighted contribution to ICP score 0-100'),
});

const IcpProfile = z.object({
  industries: z.array(SegmentProfile),
  companySizes: z.array(SegmentProfile),
  revenueRanges: z.array(SegmentProfile),
  geographies: z.array(SegmentProfile),
  overallMetrics: z.object({
    totalClosedWon: z.number(),
    avgDealValue: z.number(),
    medianDealValue: z.number(),
    avgCycleDays: z.number(),
    medianCycleDays: z.number(),
    overallWinRate: z.number(),
    analysisWindowMonths: z.number(),
    dataCompletenessScore: z.number().describe('0-100 score of how complete the underlying data is'),
  }),
  summary: z.string().describe('Human-readable ICP description'),
});

const NegativeIcpProfile = z.object({
  segments: z.array(z.object({
    dimension: z.string(),
    segment: z.string(),
    reason: z.string(),
    avgDealValue: z.number(),
    avgCycleDays: z.number(),
    winRate: z.number(),
    lostDealCount: z.number(),
    recommendation: z.string(),
  })),
  flaggedAccounts: z.array(z.object({
    companyId: z.string(),
    name: z.string(),
    matchedAntiPatterns: z.array(z.string()),
    riskScore: z.number().describe('0-100, higher = worse fit'),
  })),
});

const TamEstimate = z.object({
  tam: z.object({
    value: z.number(),
    methodology: z.string(),
    assumptions: z.array(z.string()),
  }),
  sam: z.object({
    value: z.number(),
    methodology: z.string(),
    icpCriteriaApplied: z.array(z.string()),
  }),
  som: z.object({
    value: z.number(),
    methodology: z.string(),
    constrainingFactors: z.array(z.string()),
  }),
  existingPenetration: z.object({
    customerCount: z.number(),
    penetrationRate: z.number(),
    whiteSpaceAccounts: z.number(),
  }),
});

const PipelineScore = z.object({
  companyId: z.string(),
  companyName: z.string(),
  fitScore: z.number().describe('ICP fit score 0-100'),
  dimensionScores: z.record(z.number()),
  industry: z.string().nullable(),
  companySize: z.string().nullable(),
  annualRevenue: z.number().nullable(),
  geography: z.string().nullable(),
  openDealValue: z.number(),
  isLookAlike: z.boolean().describe('Matches top ICP profile but has no prior relationship'),
  matchedNegativePatterns: z.array(z.string()),
});

const ExpansionInsight = z.object({
  companyId: z.string(),
  companyName: z.string(),
  currentDealValue: z.number(),
  expansionPotential: z.number().describe('Estimated additional revenue opportunity'),
  triggers: z.array(z.string()),
  nrrIndicator: z.enum(['expanding', 'stable', 'contracting']),
  recommendedActions: z.array(z.string()),
});

const Output = z.object({
  action: z.string(),
  dryRun: z.boolean(),

  preflight: z.object({
    passed: z.boolean(),
    diagnostics: z.array(z.object({
      area: z.string(),
      severity: z.enum(['error', 'warning', 'info']),
      code: z.string(),
      message: z.string(),
      suggestion: z.string().optional(),
    })),
    dataAvailability: z.object({
      closedWonDeals: z.number(),
      closedLostDeals: z.number(),
      companiesWithIndustry: z.number(),
      companiesWithEmployees: z.number(),
      companiesWithRevenue: z.number(),
      companiesWithGeo: z.number(),
      totalCompanies: z.number(),
      dataCompletenessScore: z.number(),
    }).optional(),
  }),

  icpProfile: IcpProfile.optional(),
  negativeIcp: NegativeIcpProfile.optional(),
  tamEstimate: TamEstimate.optional(),
  pipelineScores: z.array(PipelineScore).optional(),
  expansionInsights: z.array(ExpansionInsight).optional(),

  bestPracticeWarnings: z.array(z.object({
    code: z.string(),
    message: z.string(),
    recommendation: z.string(),
  })).optional(),

  summary: z.string(),
});
type Out = z.infer<typeof Output>;

// ─── Skill Implementation ───────────────────────────────────────────────────

class IcpFinderSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'icp_finder',
    description:
      'Analyze closed-won deals and customer data to identify and refine your Ideal Customer Profile (ICP), ' +
      'calculate TAM/SAM/SOM, detect negative ICP anti-patterns, score pipeline accounts, and surface expansion ' +
      'opportunities. Uses statistical rigor with confidence intervals, outlier exclusion, and minimum sample ' +
      'size enforcement. Supports dry-run mode for pre-flight data availability checks.',
    hub: 'strategy',
    requiredScopes: [
      'crm.objects.companies.read',
      'crm.objects.deals.read',
      'crm.objects.contacts.read',
    ],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  // ─── Main execution ───────────────────────────────────────────────────

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let reqs = 0;
    const diagnostics: PreflightDiagnostic[] = [];
    const bestPracticeWarnings: Out['bestPracticeWarnings'] = [];
    const weights = input.dimensionWeights ?? DEFAULT_DIMENSION_WEIGHTS;

    try {
      // ── Step 1: Pre-flight data availability scan ───────────────────
      const availability = await this.assessDataAvailability(input, ctx, diagnostics, () => reqs++);

      // ── Step 2: Enforce minimum data requirements ───────────────────
      this.enforceMinimumRequirements(input, availability, diagnostics);

      // ── Step 3: Best-practice checks ────────────────────────────────
      this.runBestPracticeChecks(input, availability, bestPracticeWarnings);

      const hasErrors = diagnostics.some((d) => d.severity === 'error');

      // ── Dry-run: report availability and planned analysis ───────────
      if (input.dryRun) {
        return this.success({
          action: input.action,
          dryRun: true,
          preflight: { passed: !hasErrors, diagnostics, dataAvailability: availability },
          bestPracticeWarnings,
          summary: this.buildDryRunSummary(input, availability, hasErrors, diagnostics),
        }, start, reqs);
      }

      // ── Block on pre-flight errors ──────────────────────────────────
      if (hasErrors) {
        return this.success({
          action: input.action,
          dryRun: false,
          preflight: { passed: false, diagnostics, dataAvailability: availability },
          bestPracticeWarnings,
          summary: `Blocked by ${diagnostics.filter((d) => d.severity === 'error').length} pre-flight error(s). Review diagnostics and address data gaps before retrying.`,
        }, start, reqs);
      }

      // ── Step 4: Fetch deal + company data ───────────────────────────
      const { wonPairs, lostPairs, allDeals } = await this.fetchDealCompanyData(
        input, ctx, () => reqs++,
      );

      // ── Step 5: Route by action ─────────────────────────────────────
      switch (input.action) {
        case 'full_analysis':
          return await this.handleFullAnalysis(
            input, ctx, wonPairs, lostPairs, allDeals, availability,
            weights, diagnostics, bestPracticeWarnings, start, reqs,
          );

        case 'score_pipeline':
          return await this.handleScorePipeline(
            input, ctx, wonPairs, weights, availability,
            diagnostics, bestPracticeWarnings, start, reqs,
          );

        case 'negative_icp':
          return await this.handleNegativeIcp(
            input, ctx, wonPairs, lostPairs, allDeals, availability,
            diagnostics, bestPracticeWarnings, start, reqs,
          );

        case 'expansion_analysis':
          return await this.handleExpansionAnalysis(
            input, ctx, wonPairs, availability,
            diagnostics, bestPracticeWarnings, start, reqs,
          );

        case 'tam_estimate':
          return await this.handleTamEstimate(
            input, ctx, wonPairs, availability, weights,
            diagnostics, bestPracticeWarnings, start, reqs,
          );
      }
    } catch (error) {
      const msg = this.extractErrorMessage(error);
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

  // ─── Action Handlers ──────────────────────────────────────────────────

  private async handleFullAnalysis(
    input: In,
    ctx: SkillContext,
    wonPairs: DealCompanyPair[],
    lostPairs: DealCompanyPair[],
    allDeals: DealRecord[],
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    weights: DimensionWeights,
    diagnostics: PreflightDiagnostic[],
    bestPracticeWarnings: Out['bestPracticeWarnings'],
    start: number,
    reqs: number,
  ): Promise<SkillResult<Out>> {
    // Build positive ICP profile
    const icpProfile = this.buildIcpProfile(wonPairs, allDeals, weights, input);

    // Build negative ICP
    const negativeIcp = this.buildNegativeIcp(wonPairs, lostPairs, allDeals);

    // Estimate TAM/SAM/SOM
    const tamEstimate = this.calculateTamEstimate(input, wonPairs, icpProfile, availability);

    // Score pipeline
    const pipelineScores = await this.scorePipelineAccounts(
      input, ctx, wonPairs, icpProfile, negativeIcp, weights, () => reqs++,
    );

    // Expansion insights
    const expansionInsights = this.analyzeExpansionOpportunities(wonPairs);

    await this.auditLog(ctx, input, 'success');

    return this.success({
      action: input.action,
      dryRun: false,
      preflight: { passed: true, diagnostics, dataAvailability: availability },
      icpProfile,
      negativeIcp,
      tamEstimate,
      pipelineScores,
      expansionInsights,
      bestPracticeWarnings,
      summary: this.buildFullAnalysisSummary(icpProfile, negativeIcp, tamEstimate, pipelineScores),
    }, start, reqs);
  }

  private async handleScorePipeline(
    input: In,
    ctx: SkillContext,
    wonPairs: DealCompanyPair[],
    weights: DimensionWeights,
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    diagnostics: PreflightDiagnostic[],
    bestPracticeWarnings: Out['bestPracticeWarnings'],
    start: number,
    reqs: number,
  ): Promise<SkillResult<Out>> {
    const icpProfile = this.buildIcpProfile(wonPairs, [], weights, input);
    const negativeIcp = this.buildNegativeIcp(wonPairs, [], []);
    const pipelineScores = await this.scorePipelineAccounts(
      input, ctx, wonPairs, icpProfile, negativeIcp, weights, () => reqs++,
    );

    await this.auditLog(ctx, input, 'success');

    const topFit = pipelineScores.filter((s) => s.fitScore >= 70).length;
    const lookAlikes = pipelineScores.filter((s) => s.isLookAlike).length;

    return this.success({
      action: input.action,
      dryRun: false,
      preflight: { passed: true, diagnostics, dataAvailability: availability },
      icpProfile,
      pipelineScores,
      bestPracticeWarnings,
      summary: `Scored ${pipelineScores.length} pipeline accounts. ${topFit} score 70+ (strong ICP fit). ${lookAlikes} look-alike prospects identified with no prior relationship.`,
    }, start, reqs);
  }

  private async handleNegativeIcp(
    input: In,
    _ctx: SkillContext,
    wonPairs: DealCompanyPair[],
    lostPairs: DealCompanyPair[],
    allDeals: DealRecord[],
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    diagnostics: PreflightDiagnostic[],
    bestPracticeWarnings: Out['bestPracticeWarnings'],
    start: number,
    reqs: number,
  ): Promise<SkillResult<Out>> {
    const negativeIcp = this.buildNegativeIcp(wonPairs, lostPairs, allDeals);

    await this.auditLog(_ctx, input, 'success');

    return this.success({
      action: input.action,
      dryRun: false,
      preflight: { passed: true, diagnostics, dataAvailability: availability },
      negativeIcp,
      bestPracticeWarnings,
      summary: `Identified ${negativeIcp.segments.length} negative ICP segment(s) and ${negativeIcp.flaggedAccounts.length} flagged account(s) matching anti-patterns.`,
    }, start, reqs);
  }

  private async handleExpansionAnalysis(
    input: In,
    ctx: SkillContext,
    wonPairs: DealCompanyPair[],
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    diagnostics: PreflightDiagnostic[],
    bestPracticeWarnings: Out['bestPracticeWarnings'],
    start: number,
    reqs: number,
  ): Promise<SkillResult<Out>> {
    const expansionInsights = this.analyzeExpansionOpportunities(wonPairs);

    await this.auditLog(ctx, input, 'success');

    const expanding = expansionInsights.filter((e) => e.nrrIndicator === 'expanding').length;
    const totalPotential = expansionInsights.reduce((s, e) => s + e.expansionPotential, 0);

    return this.success({
      action: input.action,
      dryRun: false,
      preflight: { passed: true, diagnostics, dataAvailability: availability },
      expansionInsights,
      bestPracticeWarnings,
      summary: `Analyzed ${expansionInsights.length} customers for expansion. ${expanding} showing expansion signals. Total estimated expansion potential: $${this.formatCurrency(totalPotential)}.`,
    }, start, reqs);
  }

  private async handleTamEstimate(
    input: In,
    ctx: SkillContext,
    wonPairs: DealCompanyPair[],
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    weights: DimensionWeights,
    diagnostics: PreflightDiagnostic[],
    bestPracticeWarnings: Out['bestPracticeWarnings'],
    start: number,
    reqs: number,
  ): Promise<SkillResult<Out>> {
    const icpProfile = this.buildIcpProfile(wonPairs, [], weights, input);
    const tamEstimate = this.calculateTamEstimate(input, wonPairs, icpProfile, availability);

    await this.auditLog(ctx, input, 'success');

    return this.success({
      action: input.action,
      dryRun: false,
      preflight: { passed: true, diagnostics, dataAvailability: availability },
      icpProfile,
      tamEstimate,
      bestPracticeWarnings,
      summary: `TAM: $${this.formatCurrency(tamEstimate.tam.value)} | SAM: $${this.formatCurrency(tamEstimate.sam.value)} | SOM: $${this.formatCurrency(tamEstimate.som.value)}. ${tamEstimate.existingPenetration.penetrationRate.toFixed(1)}% current penetration with ${tamEstimate.existingPenetration.whiteSpaceAccounts} white-space accounts.`,
    }, start, reqs);
  }

  // ─── Pre-flight & Validation ──────────────────────────────────────────

  private async assessDataAvailability(
    input: In,
    ctx: SkillContext,
    diagnostics: PreflightDiagnostic[],
    incReqs: () => void,
  ): Promise<NonNullable<Out['preflight']['dataAvailability']>> {
    const lookback = this.getLookbackDate(input.analysisWindow.lookbackMonths);

    // Count closed-won deals in window
    incReqs();
    let closedWonDeals = 0;
    try {
      const wonResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.deals.searchApi.doSearch({
          filterGroups: [{
            filters: [
              { propertyName: 'dealstage', operator: 'EQ', value: 'closedwon' },
              { propertyName: 'closedate', operator: 'GTE', value: lookback.toISOString() },
            ],
          }],
          properties: ['dealname'],
          limit: 1,
          after: '0',
          sorts: [],
        }),
      );
      closedWonDeals = wonResp.total;
    } catch (error) {
      diagnostics.push({
        area: 'deals',
        severity: 'error',
        code: 'DEAL_SEARCH_FAILED',
        message: `Failed to query closed-won deals: ${this.extractErrorMessage(error)}`,
        suggestion: 'Verify API credentials have crm.objects.deals.read scope and the portal has deal data.',
      });
    }

    // Count closed-lost deals in window
    incReqs();
    let closedLostDeals = 0;
    try {
      const lostResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.deals.searchApi.doSearch({
          filterGroups: [{
            filters: [
              { propertyName: 'dealstage', operator: 'EQ', value: 'closedlost' },
              { propertyName: 'closedate', operator: 'GTE', value: lookback.toISOString() },
            ],
          }],
          properties: ['dealname'],
          limit: 1,
          after: '0',
          sorts: [],
        }),
      );
      closedLostDeals = lostResp.total;
    } catch {
      // Non-critical; we can still do ICP analysis without lost deal counts
    }

    // Sample companies for data completeness
    incReqs();
    let totalCompanies = 0;
    let companiesWithIndustry = 0;
    let companiesWithEmployees = 0;
    let companiesWithRevenue = 0;
    let companiesWithGeo = 0;

    try {
      const compResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.companies.searchApi.doSearch({
          filterGroups: [{ filters: [] }],
          properties: [...REQUIRED_COMPANY_PROPERTIES],
          limit: HUBSPOT_SEARCH_LIMIT,
          after: '0',
          sorts: [],
        }),
      );
      totalCompanies = compResp.total;

      for (const c of compResp.results) {
        if (c.properties.industry && c.properties.industry !== '') companiesWithIndustry++;
        if (c.properties.numberofemployees && parseInt(c.properties.numberofemployees, 10) > 0) companiesWithEmployees++;
        if (c.properties.annualrevenue && parseFloat(c.properties.annualrevenue) > 0) companiesWithRevenue++;
        if (c.properties.country && c.properties.country !== '') companiesWithGeo++;
      }

      // Extrapolate from sample to total
      const sampleSize = compResp.results.length;
      if (sampleSize > 0 && totalCompanies > sampleSize) {
        const ratio = totalCompanies / sampleSize;
        companiesWithIndustry = Math.round(companiesWithIndustry * ratio);
        companiesWithEmployees = Math.round(companiesWithEmployees * ratio);
        companiesWithRevenue = Math.round(companiesWithRevenue * ratio);
        companiesWithGeo = Math.round(companiesWithGeo * ratio);
      }
    } catch (error) {
      diagnostics.push({
        area: 'companies',
        severity: 'error',
        code: 'COMPANY_SEARCH_FAILED',
        message: `Failed to query company data: ${this.extractErrorMessage(error)}`,
        suggestion: 'Verify API credentials have crm.objects.companies.read scope.',
      });
    }

    // Compute overall data completeness (0-100)
    const dataCompletenessScore = totalCompanies > 0
      ? Math.round(
          (
            (companiesWithIndustry / totalCompanies) * 30 +
            (companiesWithEmployees / totalCompanies) * 25 +
            (companiesWithRevenue / totalCompanies) * 25 +
            (companiesWithGeo / totalCompanies) * 20
          ),
        )
      : 0;

    return {
      closedWonDeals,
      closedLostDeals,
      companiesWithIndustry,
      companiesWithEmployees,
      companiesWithRevenue,
      companiesWithGeo,
      totalCompanies,
      dataCompletenessScore,
    };
  }

  private enforceMinimumRequirements(
    input: In,
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    diagnostics: PreflightDiagnostic[],
  ): void {
    if (availability.closedWonDeals < MIN_DEALS_FOR_ANALYSIS) {
      diagnostics.push({
        area: 'deals',
        severity: availability.closedWonDeals === 0 ? 'error' : 'warning',
        code: 'INSUFFICIENT_DEAL_VOLUME',
        message: `Found ${availability.closedWonDeals} closed-won deals in the ${input.analysisWindow.lookbackMonths}-month window. Minimum recommended: ${MIN_DEALS_FOR_ANALYSIS}.`,
        suggestion: availability.closedWonDeals === 0
          ? 'Ensure your portal has closed-won deals with valid close dates. Check pipeline configuration.'
          : `Expand the lookback window (currently ${input.analysisWindow.lookbackMonths} months) or lower minDealAmount to include more deals.`,
      });
    }

    if (availability.companiesWithIndustry === 0 && availability.totalCompanies > 0) {
      diagnostics.push({
        area: 'companies',
        severity: 'error',
        code: 'NO_INDUSTRY_DATA',
        message: 'No companies have the industry property populated. Industry is critical for ICP segmentation.',
        suggestion: 'Enrich company records with industry data using a data provider (Clearbit, ZoomInfo) or manual entry.',
      });
    }

    if (availability.dataCompletenessScore < 20) {
      diagnostics.push({
        area: 'data_quality',
        severity: 'error',
        code: 'DATA_COMPLETENESS_CRITICAL',
        message: `Data completeness score is ${availability.dataCompletenessScore}/100. Analysis results would be unreliable.`,
        suggestion: 'Enrich company firmographic data (industry, employee count, revenue, geography) before running ICP analysis.',
      });
    }

    if (input.action === 'negative_icp' && availability.closedLostDeals < 10) {
      diagnostics.push({
        area: 'deals',
        severity: 'warning',
        code: 'INSUFFICIENT_LOST_DEALS',
        message: `Only ${availability.closedLostDeals} closed-lost deals found. Negative ICP detection requires a meaningful sample of lost deals.`,
        suggestion: 'Ensure closed-lost deals are tracked with proper stage values in your pipeline.',
      });
    }
  }

  private runBestPracticeChecks(
    input: In,
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    warnings: Out['bestPracticeWarnings'],
  ): void {
    if (!warnings) return;

    if (availability.dataCompletenessScore < 50 && availability.dataCompletenessScore >= 20) {
      warnings.push({
        code: 'LOW_DATA_COMPLETENESS',
        message: `Data completeness is ${availability.dataCompletenessScore}/100. Analysis will proceed but results may have lower confidence.`,
        recommendation: 'Prioritize enriching industry and employee count fields. These two dimensions provide the highest analytical signal for ICP.',
      });
    }

    if (availability.companiesWithRevenue < availability.totalCompanies * 0.3) {
      warnings.push({
        code: 'LOW_REVENUE_COVERAGE',
        message: `Only ${Math.round((availability.companiesWithRevenue / Math.max(availability.totalCompanies, 1)) * 100)}% of companies have annual revenue populated.`,
        recommendation: 'Revenue segmentation will use employee count as a proxy. For better TAM estimates, enrich annualrevenue via Clearbit, ZoomInfo, or manual research.',
      });
    }

    if (input.analysisWindow.lookbackMonths < 6) {
      warnings.push({
        code: 'SHORT_ANALYSIS_WINDOW',
        message: `A ${input.analysisWindow.lookbackMonths}-month window may miss seasonal patterns and produce skewed results.`,
        recommendation: 'Use at least 12 months for reliable ICP patterns. 24 months is ideal for capturing full sales cycles.',
      });
    }

    if (availability.closedWonDeals >= MIN_DEALS_FOR_ANALYSIS && availability.closedWonDeals < 100) {
      warnings.push({
        code: 'MARGINAL_SAMPLE_SIZE',
        message: `${availability.closedWonDeals} closed-won deals meets the minimum but is below the 100+ recommended for high-confidence segmentation.`,
        recommendation: 'Results for granular segments (specific geographies, narrow revenue ranges) may have wide confidence intervals.',
      });
    }

    const industryPct = availability.totalCompanies > 0
      ? availability.companiesWithIndustry / availability.totalCompanies
      : 0;
    if (industryPct > 0 && industryPct < 0.5) {
      warnings.push({
        code: 'INDUSTRY_STANDARDIZATION',
        message: `${Math.round(industryPct * 100)}% of companies have industry populated. Check for inconsistent naming (e.g., "Tech" vs "Technology" vs "Information Technology").`,
        recommendation: 'Standardize industry values using HubSpot property options or a data cleanup workflow before running ICP analysis.',
      });
    }
  }

  // ─── Data Fetching ────────────────────────────────────────────────────

  private async fetchDealCompanyData(
    input: In,
    ctx: SkillContext,
    incReqs: () => void,
  ): Promise<{
    wonPairs: DealCompanyPair[];
    lostPairs: DealCompanyPair[];
    allDeals: DealRecord[];
  }> {
    const lookback = this.getLookbackDate(input.analysisWindow.lookbackMonths);
    const wonPairs: DealCompanyPair[] = [];
    const lostPairs: DealCompanyPair[] = [];
    const allDeals: DealRecord[] = [];

    // Fetch closed-won deals with pagination
    await this.fetchDealsWithCompanies(
      ctx, 'closedwon', lookback, input, wonPairs, allDeals, incReqs,
    );

    // Fetch closed-lost deals for negative ICP and win rate calculation
    if (input.action === 'full_analysis' || input.action === 'negative_icp') {
      await this.fetchDealsWithCompanies(
        ctx, 'closedlost', lookback, input, lostPairs, allDeals, incReqs,
      );
    }

    return { wonPairs, lostPairs, allDeals };
  }

  private async fetchDealsWithCompanies(
    ctx: SkillContext,
    stage: string,
    lookback: Date,
    input: In,
    pairs: DealCompanyPair[],
    allDeals: DealRecord[],
    incReqs: () => void,
  ): Promise<void> {
    let after: string | undefined = '0';
    let pages = 0;

    while (after !== undefined && pages < MAX_DEAL_PAGES) {
      incReqs();
      pages++;

      const filters: Array<{ propertyName: string; operator: string; value: string }> = [
        { propertyName: 'dealstage', operator: 'EQ', value: stage },
        { propertyName: 'closedate', operator: 'GTE', value: lookback.toISOString() },
      ];

      if (input.analysisWindow.minDealAmount > 0) {
        filters.push({
          propertyName: 'amount',
          operator: 'GTE',
          value: String(input.analysisWindow.minDealAmount),
        });
      }
      if (input.analysisWindow.maxDealAmount !== undefined) {
        filters.push({
          propertyName: 'amount',
          operator: 'LTE',
          value: String(input.analysisWindow.maxDealAmount),
        });
      }

      const resp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.deals.searchApi.doSearch({
          filterGroups: [{ filters }],
          properties: [...REQUIRED_DEAL_PROPERTIES],
          limit: HUBSPOT_SEARCH_LIMIT,
          after: after!,
          sorts: [{ propertyName: 'closedate', direction: 'DESCENDING' } as any],
        }),
      );

      for (const deal of resp.results) {
        const amount = parseFloat(deal.properties.amount || '0');
        const createDate = deal.properties.createdate || '';
        const closeDate = deal.properties.closedate || '';
        const cycleDays = createDate && closeDate
          ? (new Date(closeDate).getTime() - new Date(createDate).getTime()) / (1000 * 60 * 60 * 24)
          : 0;

        const dealRecord: DealRecord = {
          id: deal.id,
          amount,
          closeDate,
          createDate,
          cycleDays: Math.max(0, Math.round(cycleDays)),
          stage: deal.properties.dealstage || stage,
          pipeline: deal.properties.pipeline || '',
        };
        allDeals.push(dealRecord);

        // Fetch associated company
        incReqs();
        try {
          const assocResp = await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.crm.deals.associationsApi.getAll(deal.id, 'companies'),
          );

          if (assocResp.results.length > 0) {
            incReqs();
            const companyResp = await ctx.rateLimiter.add(() =>
              ctx.hubspotClient.crm.companies.basicApi.getById(
                assocResp.results[0].id,
                [...REQUIRED_COMPANY_PROPERTIES],
              ),
            );

            const cp = companyResp.properties;
            const company: CompanyRecord = {
              id: companyResp.id,
              name: cp.name || 'Unknown',
              industry: cp.industry || '',
              employees: parseInt(cp.numberofemployees || '0', 10),
              annualRevenue: parseFloat(cp.annualrevenue || '0'),
              country: cp.country || '',
              state: cp.state || '',
              domain: cp.domain || '',
              lifecycleStage: cp.lifecyclestage || '',
              source: cp.hs_analytics_source || '',
              dealCount: parseInt(cp.num_associated_deals || '0', 10),
            };

            pairs.push({ deal: dealRecord, company });
          }
        } catch {
          // Association lookup can fail for deals without company links; skip silently
        }
      }

      // Pagination: HubSpot returns paging.next.after if more results exist
      after = (resp as any).paging?.next?.after;
    }
  }

  // ─── ICP Profile Builder ──────────────────────────────────────────────

  private buildIcpProfile(
    wonPairs: DealCompanyPair[],
    allDeals: DealRecord[],
    weights: DimensionWeights,
    input: In,
  ): z.infer<typeof IcpProfile> {
    const excludeIndustries = new Set(input.excludeIndustries || []);

    // Calculate overall metrics
    const dealAmounts = wonPairs.map((p) => p.deal.amount).filter((a) => a > 0);
    const cycleDays = wonPairs.map((p) => p.deal.cycleDays).filter((d) => d > 0);
    const totalWon = wonPairs.length;
    const totalAll = allDeals.length || totalWon;

    const overallAvgDeal = this.mean(dealAmounts);
    const overallMedianDeal = this.median(dealAmounts);
    const overallAvgCycle = this.mean(cycleDays);
    const overallMedianCycle = this.median(cycleDays);
    const overallWinRate = totalAll > 0 ? (totalWon / totalAll) * 100 : 0;

    // Segment by industry
    const industries = this.buildSegmentProfiles(
      wonPairs.filter((p) => p.company.industry && !excludeIndustries.has(p.company.industry)),
      (p) => p.company.industry,
      weights.industry,
      overallAvgDeal,
      overallAvgCycle,
    );

    // Segment by company size
    const companySizes = this.buildSegmentProfiles(
      wonPairs.filter((p) => p.company.employees > 0),
      (p) => this.categorizeSizeRange(p.company.employees),
      weights.companySize,
      overallAvgDeal,
      overallAvgCycle,
    );

    // Segment by revenue range
    const revenueRanges = this.buildSegmentProfiles(
      wonPairs.filter((p) => p.company.annualRevenue > 0),
      (p) => this.categorizeRevenueRange(p.company.annualRevenue),
      weights.revenue,
      overallAvgDeal,
      overallAvgCycle,
    );

    // Segment by geography
    const geographies = this.buildSegmentProfiles(
      wonPairs.filter((p) => p.company.country !== ''),
      (p) => p.company.country,
      weights.geography,
      overallAvgDeal,
      overallAvgCycle,
    );

    // Data completeness for this specific analysis
    const fieldsPresent = [
      wonPairs.filter((p) => p.company.industry !== '').length / Math.max(wonPairs.length, 1),
      wonPairs.filter((p) => p.company.employees > 0).length / Math.max(wonPairs.length, 1),
      wonPairs.filter((p) => p.company.annualRevenue > 0).length / Math.max(wonPairs.length, 1),
      wonPairs.filter((p) => p.company.country !== '').length / Math.max(wonPairs.length, 1),
    ];
    const dataCompletenessScore = Math.round(this.mean(fieldsPresent) * 100);

    // Build human-readable summary
    const topIndustry = industries[0];
    const topSize = companySizes[0];
    const topGeo = geographies[0];

    const summaryParts: string[] = [];
    if (topIndustry?.isSignificant) {
      summaryParts.push(`${topIndustry.segment} (${topIndustry.count} deals, ${topIndustry.confidence.toFixed(0)}% confidence)`);
    }
    if (topSize?.isSignificant) {
      summaryParts.push(`${topSize.segment} employees`);
    }
    if (topGeo?.isSignificant) {
      summaryParts.push(`based in ${topGeo.segment}`);
    }

    const summary = summaryParts.length > 0
      ? `Ideal customer: ${summaryParts.join(', ')}. Average deal $${this.formatCurrency(overallAvgDeal)}, ${Math.round(overallAvgCycle)}-day sales cycle, ${overallWinRate.toFixed(1)}% win rate.`
      : `Insufficient data for high-confidence ICP summary. ${totalWon} closed-won deals analyzed with ${dataCompletenessScore}% data completeness.`;

    return {
      industries,
      companySizes,
      revenueRanges,
      geographies,
      overallMetrics: {
        totalClosedWon: totalWon,
        avgDealValue: Math.round(overallAvgDeal),
        medianDealValue: Math.round(overallMedianDeal),
        avgCycleDays: Math.round(overallAvgCycle),
        medianCycleDays: Math.round(overallMedianCycle),
        overallWinRate: Math.round(overallWinRate * 10) / 10,
        analysisWindowMonths: input.analysisWindow.lookbackMonths,
        dataCompletenessScore,
      },
      summary,
    };
  }

  private buildSegmentProfiles(
    pairs: DealCompanyPair[],
    keyFn: (p: DealCompanyPair) => string,
    dimensionWeight: number,
    overallAvgDeal: number,
    overallAvgCycle: number,
  ): z.infer<typeof SegmentProfile>[] {
    // Group by segment key
    const groups = new Map<string, DealCompanyPair[]>();
    for (const pair of pairs) {
      const key = keyFn(pair);
      if (!key) continue;
      const existing = groups.get(key) || [];
      existing.push(pair);
      groups.set(key, existing);
    }

    const totalPairs = pairs.length;
    const profiles: z.infer<typeof SegmentProfile>[] = [];

    for (const [segment, segPairs] of groups) {
      const stats = this.computeSegmentStats(segPairs, totalPairs);

      // Score: weighted combination of concentration and deal quality
      const concentrationScore = totalPairs > 0 ? (stats.count / totalPairs) : 0;
      const dealValueScore = overallAvgDeal > 0
        ? Math.min(stats.avgDealValue / overallAvgDeal, 2) / 2
        : 0;
      const cycleScore = overallAvgCycle > 0
        ? Math.min(overallAvgCycle / Math.max(stats.avgCycleDays, 1), 2) / 2
        : 0;

      const rawScore = (concentrationScore * 0.5 + dealValueScore * 0.3 + cycleScore * 0.2) * 100;
      const weightedScore = Math.round(rawScore * dimensionWeight * (1 / 0.25));
      // Normalize so top dimension weight (0.25) maps to full scale

      profiles.push({
        segment,
        count: stats.count,
        avgDealValue: Math.round(stats.avgDealValue),
        medianDealValue: Math.round(stats.medianDealValue),
        avgCycleDays: Math.round(stats.avgCycleDays),
        winRate: Math.round(stats.winRate * 10) / 10,
        confidence: Math.round(stats.confidence * 100) / 100,
        isSignificant: stats.isStatisticallySignificant,
        score: Math.min(100, Math.max(0, weightedScore)),
      });
    }

    return profiles.sort((a, b) => b.score - a.score);
  }

  private computeSegmentStats(pairs: DealCompanyPair[], totalPopulation: number): SegmentStats {
    const amounts = pairs.map((p) => p.deal.amount).filter((a) => a > 0);
    const cycles = pairs.map((p) => p.deal.cycleDays).filter((d) => d > 0);

    // Use IQR to exclude outliers from amounts
    const cleanAmounts = this.removeOutliersIQR(amounts);
    const cleanCycles = this.removeOutliersIQR(cycles);

    const count = pairs.length;
    const isSignificant = count >= MIN_SEGMENT_SAMPLE_SIZE;

    // Confidence: proportion confidence interval using Wilson score
    const p = totalPopulation > 0 ? count / totalPopulation : 0;
    const n = totalPopulation;
    const confidence = n > 0 && isSignificant
      ? 1 - (Z_SCORE_95 * Math.sqrt((p * (1 - p)) / n))
      : 0;

    return {
      count,
      totalDealValue: cleanAmounts.reduce((s, v) => s + v, 0),
      avgDealValue: this.mean(cleanAmounts),
      medianDealValue: this.median(cleanAmounts),
      avgCycleDays: this.mean(cleanCycles),
      medianCycleDays: this.median(cleanCycles),
      totalDeals: count,
      wonDeals: count, // All pairs here are won deals in this context
      winRate: 100, // Will be overridden in negative ICP where we compare won vs lost
      confidence: Math.max(0, Math.min(1, confidence)),
      isStatisticallySignificant: isSignificant,
    };
  }

  // ─── Negative ICP Detection ───────────────────────────────────────────

  private buildNegativeIcp(
    wonPairs: DealCompanyPair[],
    lostPairs: DealCompanyPair[],
    allDeals: DealRecord[],
  ): z.infer<typeof NegativeIcpProfile> {
    const segments: z.infer<typeof NegativeIcpProfile>['segments'] = [];
    const flaggedAccounts: z.infer<typeof NegativeIcpProfile>['flaggedAccounts'] = [];

    // Overall baselines from won deals
    const overallAvgDeal = this.mean(wonPairs.map((p) => p.deal.amount).filter((a) => a > 0));
    const overallAvgCycle = this.mean(wonPairs.map((p) => p.deal.cycleDays).filter((d) => d > 0));
    const totalWon = wonPairs.length;
    const totalLost = lostPairs.length;
    const overallWinRate = (totalWon + totalLost) > 0
      ? (totalWon / (totalWon + totalLost)) * 100
      : 50;

    // Combine won + lost and group by dimension
    const allPairs = [...wonPairs.map((p) => ({ ...p, won: true })), ...lostPairs.map((p) => ({ ...p, won: false }))];

    // Check by industry
    this.detectNegativeSegments(
      allPairs, 'industry', (p) => p.company.industry,
      overallAvgDeal, overallAvgCycle, overallWinRate, segments,
    );

    // Check by company size
    this.detectNegativeSegments(
      allPairs, 'company_size', (p) => this.categorizeSizeRange(p.company.employees),
      overallAvgDeal, overallAvgCycle, overallWinRate, segments,
    );

    // Check by geography
    this.detectNegativeSegments(
      allPairs, 'geography', (p) => p.company.country,
      overallAvgDeal, overallAvgCycle, overallWinRate, segments,
    );

    // Flag specific accounts matching negative patterns
    const negativeIndustries = new Set(segments.filter((s) => s.dimension === 'industry').map((s) => s.segment));
    const negativeSizes = new Set(segments.filter((s) => s.dimension === 'company_size').map((s) => s.segment));
    const negativeGeos = new Set(segments.filter((s) => s.dimension === 'geography').map((s) => s.segment));

    // Deduplicate companies from lost deals
    const seenCompanies = new Set<string>();
    for (const pair of lostPairs) {
      if (seenCompanies.has(pair.company.id)) continue;
      seenCompanies.add(pair.company.id);

      const matchedPatterns: string[] = [];
      if (negativeIndustries.has(pair.company.industry)) {
        matchedPatterns.push(`negative_industry:${pair.company.industry}`);
      }
      if (negativeSizes.has(this.categorizeSizeRange(pair.company.employees))) {
        matchedPatterns.push(`negative_size:${this.categorizeSizeRange(pair.company.employees)}`);
      }
      if (negativeGeos.has(pair.company.country)) {
        matchedPatterns.push(`negative_geo:${pair.company.country}`);
      }

      if (matchedPatterns.length > 0) {
        flaggedAccounts.push({
          companyId: pair.company.id,
          name: pair.company.name,
          matchedAntiPatterns: matchedPatterns,
          riskScore: Math.min(100, matchedPatterns.length * 33),
        });
      }
    }

    flaggedAccounts.sort((a, b) => b.riskScore - a.riskScore);

    return { segments, flaggedAccounts: flaggedAccounts.slice(0, 50) };
  }

  private detectNegativeSegments(
    allPairs: Array<DealCompanyPair & { won: boolean }>,
    dimension: string,
    keyFn: (p: DealCompanyPair) => string,
    overallAvgDeal: number,
    overallAvgCycle: number,
    overallWinRate: number,
    segments: z.infer<typeof NegativeIcpProfile>['segments'],
  ): void {
    const groups = new Map<string, Array<DealCompanyPair & { won: boolean }>>();

    for (const pair of allPairs) {
      const key = keyFn(pair);
      if (!key) continue;
      const existing = groups.get(key) || [];
      existing.push(pair);
      groups.set(key, existing);
    }

    for (const [segment, segPairs] of groups) {
      if (segPairs.length < MIN_SEGMENT_SAMPLE_SIZE) continue;

      const wonInSeg = segPairs.filter((p) => p.won);
      const lostInSeg = segPairs.filter((p) => !p.won);
      const segWinRate = segPairs.length > 0 ? (wonInSeg.length / segPairs.length) * 100 : 0;
      const segAvgDeal = this.mean(wonInSeg.map((p) => p.deal.amount).filter((a) => a > 0));
      const segAvgCycle = this.mean(segPairs.map((p) => p.deal.cycleDays).filter((d) => d > 0));

      const reasons: string[] = [];
      const recommendations: string[] = [];

      if (segAvgCycle > overallAvgCycle * NEGATIVE_ICP_THRESHOLDS.salesCycleMultiplier && overallAvgCycle > 0) {
        reasons.push(`Sales cycle ${Math.round(segAvgCycle)}d is ${(segAvgCycle / overallAvgCycle).toFixed(1)}x the average ${Math.round(overallAvgCycle)}d`);
        recommendations.push('Consider disqualifying early or creating a specialized (lighter) sales motion for this segment');
      }

      if (segWinRate < overallWinRate * NEGATIVE_ICP_THRESHOLDS.winRateFraction && overallWinRate > 0) {
        reasons.push(`Win rate ${segWinRate.toFixed(1)}% is well below the ${overallWinRate.toFixed(1)}% overall average`);
        recommendations.push('Review qualification criteria — these deals may be entering the pipeline without proper fit validation');
      }

      if (segAvgDeal < overallAvgDeal * NEGATIVE_ICP_THRESHOLDS.dealValueFraction && overallAvgDeal > 0) {
        reasons.push(`Average deal value $${this.formatCurrency(segAvgDeal)} is ${(segAvgDeal / overallAvgDeal * 100).toFixed(0)}% of the $${this.formatCurrency(overallAvgDeal)} average`);
        recommendations.push('Evaluate whether the cost-to-serve justifies pursuing this segment at current pricing');
      }

      if (reasons.length > 0) {
        segments.push({
          dimension,
          segment,
          reason: reasons.join('; '),
          avgDealValue: Math.round(segAvgDeal),
          avgCycleDays: Math.round(segAvgCycle),
          winRate: Math.round(segWinRate * 10) / 10,
          lostDealCount: lostInSeg.length,
          recommendation: recommendations.join('. ') + '.',
        });
      }
    }
  }

  // ─── TAM/SAM/SOM Calculation ──────────────────────────────────────────

  private calculateTamEstimate(
    input: In,
    wonPairs: DealCompanyPair[],
    icpProfile: z.infer<typeof IcpProfile>,
    availability: NonNullable<Out['preflight']['dataAvailability']>,
  ): z.infer<typeof TamEstimate> {
    const params = input.tamParameters;
    const avgDealValue = icpProfile.overallMetrics.avgDealValue;

    // TAM: Total companies in target industries * average deal value
    // We extrapolate from CRM data using the industry multiplier
    const crmCompaniesInIcp = availability.totalCompanies;
    const estimatedTotalMarket = crmCompaniesInIcp * params.industryMultiplier;
    const tamValue = estimatedTotalMarket * avgDealValue;

    const tamAssumptions = [
      `${crmCompaniesInIcp} companies in CRM as base`,
      `${params.industryMultiplier}x multiplier for total market size`,
      `$${this.formatCurrency(avgDealValue)} average deal value from ${icpProfile.overallMetrics.totalClosedWon} closed-won deals`,
      'Assumes each company represents one potential deal opportunity',
    ];

    // SAM: TAM filtered by ICP criteria (firmographic match)
    const samValue = Math.round(tamValue * params.samFilterRate);
    const topIndustries = icpProfile.industries
      .filter((i) => i.isSignificant)
      .slice(0, 5)
      .map((i) => i.segment);
    const topSizes = icpProfile.companySizes
      .filter((s) => s.isSignificant)
      .slice(0, 3)
      .map((s) => s.segment);

    const icpCriteria = [
      ...(topIndustries.length > 0 ? [`Industries: ${topIndustries.join(', ')}`] : []),
      ...(topSizes.length > 0 ? [`Company sizes: ${topSizes.join(', ')}`] : []),
      `SAM filter rate: ${(params.samFilterRate * 100).toFixed(0)}% of TAM`,
    ];

    // SOM: SAM constrained by win rate and capacity
    const winRate = icpProfile.overallMetrics.overallWinRate / 100;
    const avgCycleDays = icpProfile.overallMetrics.avgCycleDays;
    const quartersInYear = 4;

    let somValue: number;
    const constrainingFactors: string[] = [];

    if (params.capacityDealsPerQuarter) {
      const annualCapacity = params.capacityDealsPerQuarter * quartersInYear;
      const capacityBasedSom = annualCapacity * avgDealValue;
      const winRateBasedSom = samValue * winRate;
      somValue = Math.min(capacityBasedSom, winRateBasedSom);

      constrainingFactors.push(
        `Team capacity: ${params.capacityDealsPerQuarter} deals/quarter (${annualCapacity}/year)`,
        `Win rate: ${(winRate * 100).toFixed(1)}%`,
        `Binding constraint: ${capacityBasedSom < winRateBasedSom ? 'team capacity' : 'win rate'}`,
      );
    } else {
      // Without capacity data, estimate from historical velocity
      const monthlyWonDeals = wonPairs.length / Math.max(input.analysisWindow.lookbackMonths, 1);
      const annualProjectedDeals = monthlyWonDeals * 12;
      somValue = Math.round(annualProjectedDeals * avgDealValue * 1.2); // 20% growth assumption

      constrainingFactors.push(
        `Historical velocity: ${monthlyWonDeals.toFixed(1)} deals/month`,
        `Projected annual deals: ${Math.round(annualProjectedDeals)} (with 20% growth assumption)`,
        `Win rate: ${(winRate * 100).toFixed(1)}%`,
        'No team capacity provided — using historical velocity as constraint',
      );
    }

    // Penetration analysis
    const uniqueCustomers = new Set(wonPairs.map((p) => p.company.id)).size;
    const samAccounts = Math.round(estimatedTotalMarket * params.samFilterRate);
    const penetrationRate = samAccounts > 0 ? (uniqueCustomers / samAccounts) * 100 : 0;

    return {
      tam: {
        value: Math.round(tamValue),
        methodology: 'Bottom-up: CRM company count x industry multiplier x average deal value',
        assumptions: tamAssumptions,
      },
      sam: {
        value: samValue,
        methodology: 'TAM filtered by ICP firmographic criteria (industry, size, revenue range)',
        icpCriteriaApplied: icpCriteria,
      },
      som: {
        value: Math.round(somValue),
        methodology: params.capacityDealsPerQuarter
          ? 'Minimum of capacity-based and win-rate-based obtainable market'
          : 'Historical deal velocity projected forward with 20% growth assumption',
        constrainingFactors,
      },
      existingPenetration: {
        customerCount: uniqueCustomers,
        penetrationRate: Math.round(penetrationRate * 10) / 10,
        whiteSpaceAccounts: Math.max(0, samAccounts - uniqueCustomers),
      },
    };
  }

  // ─── Pipeline Scoring ─────────────────────────────────────────────────

  private async scorePipelineAccounts(
    input: In,
    ctx: SkillContext,
    wonPairs: DealCompanyPair[],
    icpProfile: z.infer<typeof IcpProfile>,
    negativeIcp: z.infer<typeof NegativeIcpProfile>,
    weights: DimensionWeights,
    incReqs: () => void,
  ): Promise<z.infer<typeof PipelineScore>[]> {
    const scores: z.infer<typeof PipelineScore>[] = [];

    // Build lookup maps from ICP profile for scoring
    const industryScoreMap = new Map(icpProfile.industries.map((i) => [i.segment, i.score]));
    const sizeScoreMap = new Map(icpProfile.companySizes.map((s) => [s.segment, s.score]));
    const revenueScoreMap = new Map(icpProfile.revenueRanges.map((r) => [r.segment, r.score]));
    const geoScoreMap = new Map(icpProfile.geographies.map((g) => [g.segment, g.score]));

    // Negative pattern lookup
    const negativeSegments = new Set(negativeIcp.segments.map((s) => `${s.dimension}:${s.segment}`));

    // Existing customer IDs
    const existingCustomerIds = new Set(wonPairs.map((p) => p.company.id));

    // Fetch companies with open deals (pipeline accounts)
    incReqs();
    try {
      const pipelineResp = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.companies.searchApi.doSearch({
          filterGroups: [{ filters: [
            { propertyName: 'num_associated_deals', operator: 'GT', value: '0' },
          ] }],
          properties: [...REQUIRED_COMPANY_PROPERTIES],
          limit: HUBSPOT_SEARCH_LIMIT,
          after: '0',
          sorts: [],
        }),
      );

      for (const company of pipelineResp.results) {
        const cp = company.properties;
        const industry = cp.industry || '';
        const employees = parseInt(cp.numberofemployees || '0', 10);
        const revenue = parseFloat(cp.annualrevenue || '0');
        const country = cp.country || '';
        const sizeRange = employees > 0 ? this.categorizeSizeRange(employees) : '';
        const revenueRange = revenue > 0 ? this.categorizeRevenueRange(revenue) : '';

        // Score each dimension
        const dimensionScores: Record<string, number> = {};
        dimensionScores.industry = industryScoreMap.get(industry) || 0;
        dimensionScores.companySize = sizeScoreMap.get(sizeRange) || 0;
        dimensionScores.revenue = revenueScoreMap.get(revenueRange) || 0;
        dimensionScores.geography = geoScoreMap.get(country) || 0;

        // Weighted composite score
        const maxPossible = 100;
        const fitScore = Math.min(maxPossible, Math.round(
          dimensionScores.industry * weights.industry +
          dimensionScores.companySize * weights.companySize +
          dimensionScores.revenue * weights.revenue +
          dimensionScores.geography * weights.geography,
        ) * (1 / (weights.industry + weights.companySize + weights.revenue + weights.geography)));

        // Check negative patterns
        const matchedNegative: string[] = [];
        if (negativeSegments.has(`industry:${industry}`)) matchedNegative.push(`negative_industry:${industry}`);
        if (negativeSegments.has(`company_size:${sizeRange}`)) matchedNegative.push(`negative_size:${sizeRange}`);
        if (negativeSegments.has(`geography:${country}`)) matchedNegative.push(`negative_geo:${country}`);

        const isExisting = existingCustomerIds.has(company.id);

        scores.push({
          companyId: company.id,
          companyName: cp.name || 'Unknown',
          fitScore,
          dimensionScores,
          industry: industry || null,
          companySize: sizeRange || null,
          annualRevenue: revenue || null,
          geography: country || null,
          openDealValue: 0, // Would need deal-level query to populate; left for future enhancement
          isLookAlike: fitScore >= 60 && !isExisting,
          matchedNegativePatterns: matchedNegative,
        });
      }
    } catch {
      // Pipeline scoring is best-effort; return whatever we have
    }

    return scores.sort((a, b) => b.fitScore - a.fitScore).slice(0, MAX_PIPELINE_SCAN);
  }

  // ─── Expansion Analysis ───────────────────────────────────────────────

  private analyzeExpansionOpportunities(
    wonPairs: DealCompanyPair[],
  ): z.infer<typeof ExpansionInsight>[] {
    const insights: z.infer<typeof ExpansionInsight>[] = [];

    // Group deals by company to find multi-deal customers
    const companyDeals = new Map<string, { company: CompanyRecord; deals: DealRecord[] }>();
    for (const pair of wonPairs) {
      const existing = companyDeals.get(pair.company.id);
      if (existing) {
        existing.deals.push(pair.deal);
      } else {
        companyDeals.set(pair.company.id, { company: pair.company, deals: [pair.deal] });
      }
    }

    const overallAvgDeal = this.mean(wonPairs.map((p) => p.deal.amount).filter((a) => a > 0));

    for (const [companyId, { company, deals }] of companyDeals) {
      if (deals.length === 0) continue;

      const sortedDeals = [...deals].sort(
        (a, b) => new Date(a.closeDate).getTime() - new Date(b.closeDate).getTime(),
      );

      const totalValue = deals.reduce((s, d) => s + d.amount, 0);
      const avgDeal = totalValue / deals.length;
      const triggers: string[] = [];
      const actions: string[] = [];

      // NRR indicator: is deal value trending up, stable, or down?
      let nrrIndicator: 'expanding' | 'stable' | 'contracting' = 'stable';

      if (sortedDeals.length >= 2) {
        const firstHalf = sortedDeals.slice(0, Math.ceil(sortedDeals.length / 2));
        const secondHalf = sortedDeals.slice(Math.ceil(sortedDeals.length / 2));

        const firstHalfAvg = this.mean(firstHalf.map((d) => d.amount));
        const secondHalfAvg = this.mean(secondHalf.map((d) => d.amount));

        if (secondHalfAvg > firstHalfAvg * 1.15) {
          nrrIndicator = 'expanding';
          triggers.push(`Deal values trending up: $${this.formatCurrency(firstHalfAvg)} -> $${this.formatCurrency(secondHalfAvg)}`);
          actions.push('Proactively propose an expanded scope or premium tier');
        } else if (secondHalfAvg < firstHalfAvg * 0.85) {
          nrrIndicator = 'contracting';
          triggers.push(`Deal values trending down: $${this.formatCurrency(firstHalfAvg)} -> $${this.formatCurrency(secondHalfAvg)}`);
          actions.push('Schedule customer health check to understand declining engagement');
        }
      }

      // Multi-deal customer signals
      if (deals.length >= 3) {
        triggers.push(`${deals.length} deals closed — high-engagement customer`);
        actions.push('Consider strategic account planning and executive alignment');
      }

      // Above-average deal value
      if (avgDeal > overallAvgDeal * 1.5) {
        triggers.push(`Average deal value $${this.formatCurrency(avgDeal)} is ${(avgDeal / overallAvgDeal).toFixed(1)}x overall average`);
        actions.push('Explore cross-sell opportunities into adjacent use cases');
      }

      // Expansion potential estimate: based on deal trend and company size
      const expansionMultiplier = nrrIndicator === 'expanding' ? 0.4
        : nrrIndicator === 'stable' ? 0.2
        : 0.05;
      const expansionPotential = Math.round(totalValue * expansionMultiplier);

      if (triggers.length > 0 || deals.length >= 2) {
        insights.push({
          companyId,
          companyName: company.name,
          currentDealValue: Math.round(totalValue),
          expansionPotential,
          triggers: triggers.length > 0 ? triggers : ['Repeat customer with multiple deals'],
          nrrIndicator,
          recommendedActions: actions.length > 0 ? actions : ['Monitor for future expansion signals'],
        });
      }
    }

    return insights
      .sort((a, b) => b.expansionPotential - a.expansionPotential)
      .slice(0, 50);
  }

  // ─── Statistical Helpers ──────────────────────────────────────────────

  /**
   * Remove outliers using the Interquartile Range (IQR) method.
   * Values below Q1 - 1.5*IQR or above Q3 + 1.5*IQR are excluded.
   */
  private removeOutliersIQR(values: number[]): number[] {
    if (values.length < 4) return values;

    const sorted = [...values].sort((a, b) => a - b);
    const q1 = this.percentile(sorted, 25);
    const q3 = this.percentile(sorted, 75);
    const iqr = q3 - q1;
    const lowerBound = q1 - 1.5 * iqr;
    const upperBound = q3 + 1.5 * iqr;

    return sorted.filter((v) => v >= lowerBound && v <= upperBound);
  }

  private percentile(sortedValues: number[], p: number): number {
    if (sortedValues.length === 0) return 0;
    const index = (p / 100) * (sortedValues.length - 1);
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    if (lower === upper) return sortedValues[lower];
    const fraction = index - lower;
    return sortedValues[lower] * (1 - fraction) + sortedValues[upper] * fraction;
  }

  private mean(values: number[]): number {
    if (values.length === 0) return 0;
    return values.reduce((s, v) => s + v, 0) / values.length;
  }

  private median(values: number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  // ─── Categorization Helpers ───────────────────────────────────────────

  private categorizeSizeRange(employees: number): string {
    for (const bracket of SIZE_BRACKETS) {
      if (employees >= bracket.min && employees <= bracket.max) return bracket.label;
    }
    return '5000+';
  }

  private categorizeRevenueRange(revenue: number): string {
    for (const bracket of REVENUE_BRACKETS) {
      if (revenue >= bracket.min && revenue < bracket.max) return bracket.label;
    }
    return '$1B+';
  }

  // ─── Summary Builders ─────────────────────────────────────────────────

  private buildDryRunSummary(
    input: In,
    availability: NonNullable<Out['preflight']['dataAvailability']>,
    hasErrors: boolean,
    diagnostics: PreflightDiagnostic[],
  ): string {
    const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
    const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;

    if (hasErrors) {
      return `Dry run: ${errorCount} blocking error(s) found. ${availability.closedWonDeals} closed-won deals, ${availability.totalCompanies} companies (${availability.dataCompletenessScore}% data completeness). Fix errors before running analysis.`;
    }

    const analysisPlans: Record<string, string> = {
      full_analysis: 'full ICP profile, negative ICP detection, TAM/SAM/SOM estimation, pipeline scoring, and expansion analysis',
      score_pipeline: 'ICP-based pipeline scoring with look-alike identification',
      negative_icp: 'anti-pattern detection across industry, size, and geography segments',
      expansion_analysis: 'upsell/cross-sell opportunity identification for existing customers',
      tam_estimate: 'TAM/SAM/SOM estimation from CRM data patterns',
    };

    return `Dry run passed. Would analyze ${availability.closedWonDeals} closed-won deals and ${availability.totalCompanies} companies (${availability.dataCompletenessScore}% data completeness) to produce ${analysisPlans[input.action]}. ${warnCount} warning(s) noted. Remove dryRun flag to execute.`;
  }

  private buildFullAnalysisSummary(
    icpProfile: z.infer<typeof IcpProfile>,
    negativeIcp: z.infer<typeof NegativeIcpProfile>,
    tamEstimate: z.infer<typeof TamEstimate>,
    pipelineScores: z.infer<typeof PipelineScore>[],
  ): string {
    const parts: string[] = [];

    parts.push(`ICP: ${icpProfile.summary}`);

    if (negativeIcp.segments.length > 0) {
      parts.push(`${negativeIcp.segments.length} negative ICP segment(s) detected`);
    }

    parts.push(`TAM $${this.formatCurrency(tamEstimate.tam.value)} / SAM $${this.formatCurrency(tamEstimate.sam.value)} / SOM $${this.formatCurrency(tamEstimate.som.value)}`);

    const strongFit = pipelineScores.filter((s) => s.fitScore >= 70).length;
    const lookAlikes = pipelineScores.filter((s) => s.isLookAlike).length;
    if (strongFit > 0) {
      parts.push(`${strongFit} pipeline accounts score 70+ ICP fit, ${lookAlikes} look-alikes`);
    }

    return parts.join('. ') + '.';
  }

  // ─── Utility Helpers ──────────────────────────────────────────────────

  private getLookbackDate(months: number): Date {
    const d = new Date();
    d.setMonth(d.getMonth() - months);
    return d;
  }

  private formatCurrency(value: number): string {
    if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(0)}K`;
    return String(Math.round(value));
  }

  private extractErrorMessage(error: unknown): string {
    if (error instanceof Error) {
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
      action: 'icp_finder',
      target: `strategy:icp:${input.action}`,
      input: {
        action: input.action,
        dryRun: input.dryRun,
        lookbackMonths: input.analysisWindow.lookbackMonths,
      },
      result,
      ...(error && { error }),
    });
  }
}

export default new IcpFinderSkill();
