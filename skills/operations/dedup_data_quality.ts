import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

// ─── Constants ──────────────────────────────────────────────────────────────

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', 'tempmail.com', 'throwaway.email',
  'yopmail.com', 'sharklasers.com', 'guerrillamailblock.com', 'grr.la',
  'dispostable.com', 'trashmail.com', 'fakeinbox.com', 'mailnesia.com',
  'maildrop.cc', 'discard.email', 'mailcatch.com', 'temp-mail.org',
  'getnada.com', 'tempail.com', 'mohmal.com', 'burnermail.io',
  'trash-mail.com', 'harakirimail.com', 'tmail.ws', '10minutemail.com',
  'minuteinbox.com', 'emailondeck.com', 'guerrillamail.info',
  'guerrillamail.net', 'guerrillamail.de', 'mailinator.net',
  'mailinator.org', 'mailforspam.com', 'safetymail.info',
  'spamgourmet.com', 'mytemp.email', 'tempmailaddress.com',
  'jetable.org', 'mailexpire.com', 'incognitomail.org',
  'guerrillamail.biz', 'throwam.com', 'filzmail.com',
]);

const COMMON_DOMAIN_TYPOS: Record<string, string> = {
  'gmial.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gamil.com': 'gmail.com',
  'gmai.com': 'gmail.com', 'gmali.com': 'gmail.com', 'gmail.co': 'gmail.com',
  'gmail.cm': 'gmail.com', 'gnail.com': 'gmail.com', 'gmail.con': 'gmail.com',
  'gmaill.com': 'gmail.com', 'gmail.cmo': 'gmail.com', 'gmailcom': 'gmail.com',
  'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yhoo.com': 'yahoo.com',
  'yahoo.co': 'yahoo.com', 'yahoo.cm': 'yahoo.com', 'yahoo.con': 'yahoo.com',
  'yhaoo.com': 'yahoo.com', 'yaoo.com': 'yahoo.com',
  'hotmal.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmial.com': 'hotmail.com',
  'hotamil.com': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'hotmail.cm': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outloo.com': 'outlook.com', 'outlook.co': 'outlook.com',
  'outllook.com': 'outlook.com', 'oultook.com': 'outlook.com',
  'aol.co': 'aol.com', 'aol.cm': 'aol.com',
  'icloud.co': 'icloud.com', 'iclud.com': 'icloud.com',
};

const COMPANY_SUFFIXES = /\b(inc\.?|llc\.?|ltd\.?|corp\.?|corporation|incorporated|company|co\.?|limited|plc\.?|gmbh|ag|sa|s\.?a\.?|s\.?r\.?l\.?|pty\.?|pvt\.?)\s*$/i;

const ROLE_BASED_PREFIXES = new Set([
  'info', 'admin', 'support', 'sales', 'contact', 'hello', 'team', 'office',
  'billing', 'noreply', 'no-reply', 'marketing', 'help', 'hr', 'careers',
  'legal', 'press', 'media', 'webmaster', 'postmaster', 'abuse', 'feedback',
  'enquiries', 'inquiries', 'general', 'accounts', 'service', 'ops', 'operations',
]);

/** Field importance weights for data completeness scoring (higher = more important). */
const FIELD_WEIGHTS: Record<string, Record<string, number>> = {
  contacts: { email: 10, firstname: 7, lastname: 7, phone: 5, company: 4, hubspot_owner_id: 3 },
  companies: { domain: 10, name: 8, phone: 4, industry: 3, hubspot_owner_id: 3 },
  deals: { dealname: 9, amount: 7, dealstage: 8, pipeline: 5, hubspot_owner_id: 3 },
};

// ─── Input / Output Schemas ─────────────────────────────────────────────────

const Input = z.object({
  objectType: z.enum(['contacts', 'companies', 'deals']).describe('Object type to scan'),
  checks: z.array(z.enum([
    'duplicate_email', 'duplicate_name', 'duplicate_phone', 'duplicate_domain',
    'missing_email', 'missing_name', 'missing_phone', 'missing_company',
    'invalid_email_format', 'invalid_phone_format', 'invalid_url',
    'outdated_records', 'empty_required_fields', 'inconsistent_formatting',
    'suspected_junk', 'role_based_emails',
    'disposable_emails', 'domain_typos', 'sequential_test_records',
    'bot_spam_patterns', 'data_entry_errors',
  ])).min(1).describe('Quality and dedup checks to run'),
  matchThreshold: z.number().min(0.5).max(1.0).default(0.85)
    .describe('Similarity threshold for fuzzy duplicate matching (0.5-1.0)'),
  scanLimit: z.number().int().min(50).max(10000).default(500)
    .describe('Max records to scan'),
  outdatedDays: z.number().int().min(30).default(365)
    .describe('Days since last activity to flag as outdated'),
  groupByOwner: z.boolean().default(false)
    .describe('Group issues by record owner for accountability'),
  exportReport: z.boolean().default(true)
    .describe('Include detailed report for CSV export'),
});
type In = z.infer<typeof Input>;

const DuplicateRecord = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  lastActivity: z.string().nullable(),
  createDate: z.string(),
  completenessScore: z.number().describe('0-100 data completeness score'),
  filledFields: z.number(),
  totalFields: z.number(),
});

const DuplicateGroup = z.object({
  matchType: z.string(),
  confidence: z.number().describe('0-100 confidence that these are true duplicates'),
  confidenceReasons: z.array(z.string()).describe('Why these records were flagged as duplicates'),
  matchStrategies: z.array(z.string()).describe('Which matching strategies matched'),
  records: z.array(DuplicateRecord),
  suggestedPrimary: z.string(),
  primaryReasons: z.array(z.string()).describe('Why this record is recommended as primary'),
});

const Output = z.object({
  scanned: z.number(),
  totalIssues: z.number(),
  duplicateGroups: z.array(DuplicateGroup),
  dataIssues: z.array(z.object({
    check: z.string(),
    severity: z.enum(['critical', 'high', 'medium', 'low']),
    count: z.number(),
    sampleRecords: z.array(z.object({
      id: z.string(),
      name: z.string(),
      issue: z.string(),
      currentValue: z.string().nullable(),
      suggestedFix: z.string().nullable(),
    })),
    remediation: z.string().describe('Specific steps to fix this issue category'),
  })),
  ownerBreakdown: z.array(z.object({
    ownerId: z.string(),
    ownerName: z.string(),
    issueCount: z.number(),
    topIssues: z.array(z.string()),
    duplicateCount: z.number(),
    dataQualityCount: z.number(),
  })).optional(),
  trendAnalysis: z.object({
    estimatedDuplicateCreationRate: z.string().nullable(),
    estimatedDataDecayRate: z.string().nullable(),
    oldestRecord: z.string().nullable(),
    newestRecord: z.string().nullable(),
    recordAgeDistribution: z.object({
      last30Days: z.number(),
      last90Days: z.number(),
      last365Days: z.number(),
      older: z.number(),
    }),
  }).optional(),
  summary: z.object({
    healthScore: z.number(),
    duplicateRate: z.number(),
    missingDataRate: z.number(),
    averageCompleteness: z.number(),
    recommendations: z.array(z.string()),
  }),
});
type Out = z.infer<typeof Output>;

// ─── Internal Types ─────────────────────────────────────────────────────────

interface CrmRecord {
  id: string;
  properties: Record<string, string | null>;
  createdAt: string;
}

interface MatchResult {
  strategy: string;
  similarity: number;
  detail: string;
}

// ─── Skill Implementation ───────────────────────────────────────────────────

class DedupDataQualitySkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'dedup_data_quality',
    description:
      'Production-grade duplicate detection and data quality scanner for HubSpot CRM. ' +
      'Uses multi-strategy fuzzy matching (exact, normalized, phonetic, domain grouping, ' +
      'company normalization, phone normalization) with confidence scoring. Detects ' +
      'disposable emails, domain typos, sequential test records, bot/spam patterns, ' +
      'data entry errors, and more. Provides merge recommendations with reasoning, ' +
      'owner accountability breakdowns, and trend analysis. Read-only — never deletes ' +
      'or merges records.',
    hub: 'operations',
    requiredScopes: ['crm.objects.contacts.read', 'crm.objects.companies.read'],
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
      // ── Fetch records in batches ──────────────────────────────────────
      const properties = this.getPropertiesForObjectType(input.objectType);
      const records: CrmRecord[] = [];
      let after: string | undefined;

      while (records.length < input.scanLimit) {
        reqs++;
        const batchSize = Math.min(100, input.scanLimit - records.length);
        const response = await ctx.rateLimiter.add(() =>
          (ctx.hubspotClient.crm as any)[input.objectType].basicApi.getPage(
            batchSize, after, properties,
          ),
        );
        for (const r of response.results) {
          records.push({
            id: r.id,
            properties: r.properties,
            createdAt: r.createdAt?.toISOString?.() || r.properties.createdate || '',
          });
        }
        if (!response.paging?.next?.after) break;
        after = response.paging.next.after;
      }

      // ── Run checks ────────────────────────────────────────────────────
      const duplicateGroups: Out['duplicateGroups'] = [];
      const dataIssues: Out['dataIssues'] = [];
      const ownerIssueMap = new Map<string, { name: string; dupCount: number; qualityCount: number; issues: string[] }>();

      // Dedup checks — multi-strategy matching
      const dupChecks = input.checks.filter((c) => c.startsWith('duplicate_'));
      for (const check of dupChecks) {
        const groups = this.findDuplicatesMultiStrategy(records, check, input.matchThreshold, input.objectType);
        duplicateGroups.push(...groups);
      }

      // Data quality checks
      const qualityChecks = input.checks.filter((c) => !c.startsWith('duplicate_'));
      for (const check of qualityChecks) {
        const issue = this.runQualityCheck(records, check, input.outdatedDays, input.objectType);
        if (issue.count > 0) dataIssues.push(issue);
      }

      // ── Owner accountability breakdown ────────────────────────────────
      let ownerBreakdown: Out['ownerBreakdown'] | undefined;
      if (input.groupByOwner) {
        // Seed all owners
        for (const record of records) {
          const ownerId = record.properties.hubspot_owner_id || 'unassigned';
          if (!ownerIssueMap.has(ownerId)) {
            ownerIssueMap.set(ownerId, {
              name: ownerId === 'unassigned' ? 'Unassigned' : `Owner ${ownerId}`,
              dupCount: 0,
              qualityCount: 0,
              issues: [],
            });
          }
        }
        // Attribute duplicates to owners
        for (const group of duplicateGroups) {
          for (const rec of group.records) {
            const fullRecord = records.find((r) => r.id === rec.id);
            const ownerId = fullRecord?.properties.hubspot_owner_id || 'unassigned';
            const entry = ownerIssueMap.get(ownerId);
            if (entry) {
              entry.dupCount++;
              entry.issues.push(group.matchType);
            }
          }
        }
        // Attribute quality issues to owners
        for (const issue of dataIssues) {
          for (const sample of issue.sampleRecords) {
            const fullRecord = records.find((r) => r.id === sample.id);
            const ownerId = fullRecord?.properties.hubspot_owner_id || 'unassigned';
            const entry = ownerIssueMap.get(ownerId);
            if (entry) {
              entry.qualityCount++;
              entry.issues.push(issue.check);
            }
          }
        }
        ownerBreakdown = [...ownerIssueMap.entries()]
          .map(([ownerId, data]) => ({
            ownerId,
            ownerName: data.name,
            issueCount: data.dupCount + data.qualityCount,
            duplicateCount: data.dupCount,
            dataQualityCount: data.qualityCount,
            topIssues: [...new Set(data.issues)].slice(0, 5),
          }))
          .filter((o) => o.issueCount > 0)
          .sort((a, b) => b.issueCount - a.issueCount);
      }

      // ── Trend analysis ────────────────────────────────────────────────
      const trendAnalysis = this.analyzeTrends(records, duplicateGroups);

      // ── Compute summary metrics ───────────────────────────────────────
      const dupRecordCount = duplicateGroups.reduce((acc, g) => acc + g.records.length - 1, 0);
      const totalIssues = dupRecordCount + dataIssues.reduce((acc, i) => acc + i.count, 0);

      const duplicateRate = records.length > 0
        ? Math.round((dupRecordCount / records.length) * 100)
        : 0;
      const missingDataRate = records.length > 0
        ? Math.round(
          (dataIssues
            .filter((i) => i.check.startsWith('missing_'))
            .reduce((acc, i) => acc + i.count, 0) / records.length) * 100,
        )
        : 0;

      const averageCompleteness = records.length > 0
        ? Math.round(
          records.reduce((sum, r) => sum + this.computeCompletenessScore(r, input.objectType), 0) / records.length,
        )
        : 0;

      const healthScore = Math.max(0, Math.min(100, Math.round(
        100
        - duplicateRate * 1.5
        - missingDataRate * 1.0
        - Math.min(20, totalIssues / Math.max(1, records.length) * 50),
      )));

      const recommendations = this.generateRecommendations(
        duplicateGroups, dataIssues, duplicateRate, missingDataRate, averageCompleteness, records.length,
      );

      return this.success({
        scanned: records.length,
        totalIssues,
        duplicateGroups: duplicateGroups.slice(0, 50),
        dataIssues,
        ownerBreakdown,
        trendAnalysis,
        summary: {
          healthScore,
          duplicateRate,
          missingDataRate,
          averageCompleteness,
          recommendations,
        },
      }, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, reqs);
    }
  }

  // ─── Properties per Object Type ─────────────────────────────────────────

  private getPropertiesForObjectType(objectType: string): string[] {
    if (objectType === 'companies') {
      return [
        'name', 'domain', 'phone', 'industry', 'hubspot_owner_id',
        'createdate', 'lastmodifieddate', 'notes_last_updated',
        'hs_object_id', 'num_associated_contacts', 'city', 'state', 'country',
      ];
    }
    if (objectType === 'deals') {
      return [
        'dealname', 'amount', 'dealstage', 'pipeline', 'hubspot_owner_id',
        'createdate', 'lastmodifieddate', 'notes_last_updated',
        'hs_object_id', 'num_associated_contacts',
      ];
    }
    return [
      'email', 'firstname', 'lastname', 'phone', 'company',
      'hubspot_owner_id', 'createdate', 'lastmodifieddate',
      'notes_last_updated', 'hs_object_id', 'jobtitle',
      'num_associated_deals', 'city', 'state', 'country',
    ];
  }

  // ─── Multi-Strategy Duplicate Detection ─────────────────────────────────

  private findDuplicatesMultiStrategy(
    records: CrmRecord[], check: string, threshold: number, objectType: string,
  ): Out['duplicateGroups'] {
    const groups: Out['duplicateGroups'] = [];
    const matched = new Set<string>();

    for (let i = 0; i < records.length; i++) {
      if (matched.has(records[i].id)) continue;

      const group: Array<z.infer<typeof DuplicateRecord>> = [];
      const groupMatches: MatchResult[][] = [];

      for (let j = i + 1; j < records.length; j++) {
        if (matched.has(records[j].id)) continue;
        const matches = this.compareRecords(records[i], records[j], check, objectType);
        if (matches.length === 0) continue;

        // Compute aggregate similarity for this pair
        const bestSimilarity = Math.max(...matches.map((m) => m.similarity));
        if (bestSimilarity < threshold) continue;

        if (group.length === 0) {
          group.push(this.toRecordSummary(records[i], objectType));
          groupMatches.push([]);
        }
        group.push(this.toRecordSummary(records[j], objectType));
        groupMatches.push(matches);
        matched.add(records[j].id);
      }

      if (group.length > 0) {
        matched.add(records[i].id);

        // Flatten all match results for this group
        const allMatches = groupMatches.flat();
        const strategies = [...new Set(allMatches.map((m) => m.strategy))];
        const confidenceReasons = [...new Set(allMatches.map((m) => m.detail))];

        // Compute group confidence score (0-100)
        const confidence = this.computeGroupConfidence(allMatches, group.length);

        // Determine primary record with reasoning
        const { primaryId, reasons } = this.selectPrimaryRecord(group, records, objectType);

        groups.push({
          matchType: check,
          confidence,
          confidenceReasons,
          matchStrategies: strategies,
          records: group,
          suggestedPrimary: primaryId,
          primaryReasons: reasons,
        });
      }
    }

    return groups;
  }

  /**
   * Compare two records using all applicable matching strategies for the given check.
   * Returns an array of successful matches (empty if no match).
   */
  private compareRecords(a: CrmRecord, b: CrmRecord, check: string, objectType: string): MatchResult[] {
    const matches: MatchResult[] = [];

    switch (check) {
      case 'duplicate_email': {
        const emailA = a.properties.email?.trim().toLowerCase();
        const emailB = b.properties.email?.trim().toLowerCase();
        if (!emailA || !emailB) break;

        // Exact match
        if (emailA === emailB) {
          matches.push({ strategy: 'exact', similarity: 1.0, detail: `Exact email match: ${emailA}` });
          break;
        }
        // Normalized match (strip dots from local part for gmail-style aliases)
        const normA = this.normalizeEmail(emailA);
        const normB = this.normalizeEmail(emailB);
        if (normA === normB) {
          matches.push({ strategy: 'normalized', similarity: 0.95, detail: `Emails match after normalization: ${emailA} ~ ${emailB}` });
          break;
        }
        // Domain grouping — same local part, different domain (possible typo)
        const [localA, domainA] = emailA.split('@');
        const [localB, domainB] = emailB.split('@');
        if (localA && localB && localA === localB && domainA !== domainB) {
          const domSim = this.levenshteinSimilarity(domainA, domainB);
          if (domSim >= 0.8) {
            matches.push({ strategy: 'domain_typo', similarity: 0.9, detail: `Same local part "${localA}" with similar domains: ${domainA} vs ${domainB}` });
          }
        }
        // Fuzzy on full email
        const sim = this.levenshteinSimilarity(emailA, emailB);
        if (sim >= 0.9) {
          matches.push({ strategy: 'fuzzy', similarity: sim, detail: `Emails are ${Math.round(sim * 100)}% similar: ${emailA} ~ ${emailB}` });
        }
        break;
      }

      case 'duplicate_name': {
        const nameA = this.getFullName(a, objectType);
        const nameB = this.getFullName(b, objectType);
        if (!nameA || !nameB) break;

        // Exact
        if (nameA.toLowerCase() === nameB.toLowerCase()) {
          matches.push({ strategy: 'exact', similarity: 1.0, detail: `Exact name match: "${nameA}"` });
          break;
        }
        // Normalized (remove special chars, extra spaces)
        const normA = this.normalizeName(nameA);
        const normB = this.normalizeName(nameB);
        if (normA === normB) {
          matches.push({ strategy: 'normalized', similarity: 0.95, detail: `Names match after normalization: "${nameA}" ~ "${nameB}"` });
          break;
        }
        // Phonetic similarity (Soundex)
        if (normA.length >= 2 && normB.length >= 2) {
          const soundexA = this.soundex(normA);
          const soundexB = this.soundex(normB);
          if (soundexA === soundexB) {
            matches.push({ strategy: 'phonetic', similarity: 0.85, detail: `Names sound similar (Soundex ${soundexA}): "${nameA}" ~ "${nameB}"` });
          }
        }
        // Fuzzy Levenshtein
        const sim = this.levenshteinSimilarity(normA, normB);
        if (sim >= 0.85) {
          matches.push({ strategy: 'fuzzy', similarity: sim, detail: `Names are ${Math.round(sim * 100)}% similar: "${nameA}" ~ "${nameB}"` });
        }
        // Token-based (handles "John Smith" vs "Smith, John")
        const tokenSim = this.tokenSimilarity(normA, normB);
        if (tokenSim >= 0.9 && !matches.some((m) => m.strategy === 'fuzzy')) {
          matches.push({ strategy: 'token_reorder', similarity: tokenSim, detail: `Name tokens match (reordered): "${nameA}" ~ "${nameB}"` });
        }
        break;
      }

      case 'duplicate_phone': {
        const phoneA = a.properties.phone;
        const phoneB = b.properties.phone;
        if (!phoneA || !phoneB) break;

        const normA = this.normalizePhone(phoneA);
        const normB = this.normalizePhone(phoneB);
        if (!normA || !normB) break;

        if (normA === normB) {
          matches.push({ strategy: 'normalized', similarity: 1.0, detail: `Phone numbers match after normalization: ${phoneA} ~ ${phoneB}` });
        } else {
          // Compare last 10 digits (ignores country code differences)
          const tailA = normA.slice(-10);
          const tailB = normB.slice(-10);
          if (tailA.length >= 7 && tailA === tailB) {
            matches.push({ strategy: 'tail_match', similarity: 0.95, detail: `Phone last 10 digits match: ${phoneA} ~ ${phoneB}` });
          }
          // Detect transposed digits
          if (tailA.length === tailB.length && this.isTransposition(tailA, tailB)) {
            matches.push({ strategy: 'transposition', similarity: 0.85, detail: `Phone numbers differ by transposed digits: ${phoneA} ~ ${phoneB}` });
          }
        }
        break;
      }

      case 'duplicate_domain': {
        const domA = a.properties.domain?.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').replace(/\/+$/, '');
        const domB = b.properties.domain?.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').replace(/\/+$/, '');
        if (!domA || !domB) break;

        if (domA === domB) {
          matches.push({ strategy: 'exact', similarity: 1.0, detail: `Exact domain match: ${domA}` });
          break;
        }
        // Company name normalization for companies
        if (objectType === 'companies') {
          const compA = this.normalizeCompanyName(a.properties.name || '');
          const compB = this.normalizeCompanyName(b.properties.name || '');
          if (compA && compB && compA === compB) {
            matches.push({ strategy: 'company_name', similarity: 0.9, detail: `Company names match after normalization: "${a.properties.name}" ~ "${b.properties.name}"` });
          }
        }
        // Fuzzy domain
        const sim = this.levenshteinSimilarity(domA, domB);
        if (sim >= 0.9) {
          matches.push({ strategy: 'fuzzy', similarity: sim, detail: `Domains are ${Math.round(sim * 100)}% similar: ${domA} ~ ${domB}` });
        }
        break;
      }
    }

    return matches;
  }

  // ─── Confidence Scoring ─────────────────────────────────────────────────

  /**
   * Compute a 0-100 confidence score for a duplicate group.
   * Factors: number of matching strategies, average similarity, group size.
   */
  private computeGroupConfidence(matches: MatchResult[], groupSize: number): number {
    if (matches.length === 0) return 0;

    const avgSimilarity = matches.reduce((sum, m) => sum + m.similarity, 0) / matches.length;
    const strategyCount = new Set(matches.map((m) => m.strategy)).size;

    // Base confidence from average similarity (0-60 points)
    let confidence = avgSimilarity * 60;

    // Bonus for multiple matching strategies (0-25 points)
    confidence += Math.min(25, strategyCount * 10);

    // Bonus for exact matches (0-15 points)
    const hasExact = matches.some((m) => m.strategy === 'exact');
    if (hasExact) confidence += 15;

    // Small penalty for very large groups (could be false positives)
    if (groupSize > 5) confidence -= Math.min(10, (groupSize - 5) * 2);

    return Math.round(Math.max(0, Math.min(100, confidence)));
  }

  // ─── Primary Record Selection ───────────────────────────────────────────

  private selectPrimaryRecord(
    group: Array<z.infer<typeof DuplicateRecord>>,
    allRecords: CrmRecord[],
    objectType: string,
  ): { primaryId: string; reasons: string[] } {
    let bestId = group[0].id;
    let bestScore = -Infinity;
    let bestReasons: string[] = [];

    for (const rec of group) {
      const fullRecord = allRecords.find((r) => r.id === rec.id);
      const reasons: string[] = [];
      let score = 0;

      // Factor 1: Data completeness (0-40 points)
      const completeness = rec.completenessScore;
      const completenessPoints = (completeness / 100) * 40;
      score += completenessPoints;
      if (completeness > 80) reasons.push(`Most complete data (${completeness}%)`);

      // Factor 2: Most recent activity (0-30 points)
      const lastActivity = rec.lastActivity ? new Date(rec.lastActivity).getTime() : 0;
      const now = Date.now();
      const daysSinceActivity = lastActivity > 0 ? (now - lastActivity) / (1000 * 60 * 60 * 24) : 9999;
      if (daysSinceActivity < 30) {
        score += 30;
        reasons.push('Active in last 30 days');
      } else if (daysSinceActivity < 90) {
        score += 20;
        reasons.push('Active in last 90 days');
      } else if (daysSinceActivity < 365) {
        score += 10;
      }

      // Factor 3: Longest history / earliest create date (0-15 points)
      const createTime = new Date(rec.createDate).getTime();
      const ageInDays = (now - createTime) / (1000 * 60 * 60 * 24);
      if (ageInDays > 365) {
        score += 15;
        reasons.push(`Longest history (created ${Math.round(ageInDays)} days ago)`);
      } else if (ageInDays > 90) {
        score += 10;
      } else {
        score += 5;
      }

      // Factor 4: Associations (0-15 points)
      if (fullRecord) {
        const assocDeals = parseInt(fullRecord.properties.num_associated_deals || '0', 10);
        const assocContacts = parseInt(fullRecord.properties.num_associated_contacts || '0', 10);
        const assocScore = Math.min(15, (assocDeals + assocContacts) * 3);
        score += assocScore;
        if (assocDeals + assocContacts > 0) {
          reasons.push(`${assocDeals + assocContacts} associations`);
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestId = rec.id;
        bestReasons = reasons.length > 0 ? reasons : ['Highest overall score among group'];
      }
    }

    return { primaryId: bestId, reasons: bestReasons };
  }

  // ─── Data Completeness Scoring ──────────────────────────────────────────

  private computeCompletenessScore(record: CrmRecord, objectType: string): number {
    const weights = FIELD_WEIGHTS[objectType] || FIELD_WEIGHTS.contacts;
    let totalWeight = 0;
    let filledWeight = 0;

    for (const [field, weight] of Object.entries(weights)) {
      totalWeight += weight;
      const value = record.properties[field];
      if (value && value.trim() !== '') {
        filledWeight += weight;
      }
    }

    return totalWeight > 0 ? Math.round((filledWeight / totalWeight) * 100) : 0;
  }

  private countFilledFields(record: CrmRecord, objectType: string): { filled: number; total: number } {
    const weights = FIELD_WEIGHTS[objectType] || FIELD_WEIGHTS.contacts;
    const fields = Object.keys(weights);
    let filled = 0;
    for (const field of fields) {
      const value = record.properties[field];
      if (value && value.trim() !== '') filled++;
    }
    return { filled, total: fields.length };
  }

  // ─── Record Summary Builder ─────────────────────────────────────────────

  private toRecordSummary(r: CrmRecord, objectType: string): z.infer<typeof DuplicateRecord> {
    const { filled, total } = this.countFilledFields(r, objectType);
    return {
      id: r.id,
      name: this.getFullName(r, objectType) || 'Unknown',
      email: r.properties.email || null,
      phone: r.properties.phone || null,
      lastActivity: r.properties.notes_last_updated || r.properties.lastmodifieddate || null,
      createDate: r.createdAt,
      completenessScore: this.computeCompletenessScore(r, objectType),
      filledFields: filled,
      totalFields: total,
    };
  }

  // ─── Quality Checks ────────────────────────────────────────────────────

  private runQualityCheck(
    records: CrmRecord[], check: string, outdatedDays: number, objectType: string,
  ): Out['dataIssues'][0] {
    const samples: Out['dataIssues'][0]['sampleRecords'] = [];
    let severity: 'critical' | 'high' | 'medium' | 'low';
    let remediation = '';

    switch (check) {
      case 'missing_email':
        severity = 'high';
        remediation = 'Add email addresses to these records. Consider requiring email on all intake forms and import templates.';
        for (const r of records) {
          if (!r.properties.email) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: 'No email address',
              currentValue: null,
              suggestedFix: 'Add a valid email address to this record',
            });
          }
        }
        break;

      case 'missing_name':
        severity = 'medium';
        remediation = 'Add names to these records. Require first/last name fields on forms.';
        for (const r of records) {
          if (!r.properties.firstname && !r.properties.lastname && !r.properties.name) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: 'No name',
              currentValue: r.properties.email || null,
              suggestedFix: 'Add first and last name',
            });
          }
        }
        break;

      case 'missing_phone':
        severity = 'low';
        remediation = 'Add phone numbers where possible. Consider adding phone fields to key conversion forms.';
        for (const r of records) {
          if (!r.properties.phone) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: 'No phone number',
              currentValue: null,
              suggestedFix: 'Add a phone number',
            });
          }
        }
        break;

      case 'missing_company':
        severity = 'medium';
        remediation = 'Associate contacts with companies. Use HubSpot auto-association by email domain or manually link records.';
        for (const r of records) {
          if (!r.properties.company) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: 'No company association',
              currentValue: null,
              suggestedFix: 'Associate with a company record',
            });
          }
        }
        break;

      case 'invalid_email_format':
        severity = 'high';
        remediation = 'Fix invalid email formats. Add email validation to forms and import processes.';
        for (const r of records) {
          const email = r.properties.email;
          if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: `Invalid email format: ${email}`,
              currentValue: email,
              suggestedFix: 'Correct the email format or remove if invalid',
            });
          }
        }
        break;

      case 'invalid_phone_format':
        severity = 'low';
        remediation = 'Standardize phone number formats. Consider using a phone field formatter in HubSpot or on forms.';
        for (const r of records) {
          const phone = r.properties.phone;
          if (phone && !/^\+?[\d\s()./-]{7,20}$/.test(phone.trim())) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: `Invalid phone format: ${phone}`,
              currentValue: phone,
              suggestedFix: 'Reformat to a standard phone format like +1 (555) 123-4567',
            });
          }
        }
        break;

      case 'invalid_url':
        severity = 'medium';
        remediation = 'Fix invalid domain/URL values. Strip protocols and trailing slashes for consistency.';
        for (const r of records) {
          const domain = r.properties.domain;
          if (domain && !/^[a-zA-Z0-9][a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(domain.trim().replace(/^https?:\/\//, '').replace(/\/+$/, ''))) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: `Invalid domain: ${domain}`,
              currentValue: domain,
              suggestedFix: 'Correct the domain format (e.g., example.com)',
            });
          }
        }
        break;

      case 'outdated_records':
        severity = 'medium';
        remediation = `These records have had no activity in ${outdatedDays}+ days. Review for re-engagement campaigns, archival, or deletion.`;
        for (const r of records) {
          const lastMod = r.properties.notes_last_updated || r.properties.lastmodifieddate;
          if (lastMod) {
            const daysSince = (Date.now() - new Date(lastMod).getTime()) / (1000 * 60 * 60 * 24);
            if (daysSince > outdatedDays) {
              samples.push({
                id: r.id,
                name: this.getDisplayName(r, objectType),
                issue: `No activity in ${Math.round(daysSince)} days`,
                currentValue: lastMod,
                suggestedFix: 'Consider re-engagement campaign, archive, or mark as inactive',
              });
            }
          }
        }
        break;

      case 'empty_required_fields': {
        severity = 'medium';
        remediation = 'Fill in required fields. Audit your form submissions and import templates to ensure mandatory fields are captured.';
        const requiredFields = objectType === 'companies'
          ? ['name', 'domain']
          : objectType === 'deals'
            ? ['dealname', 'dealstage']
            : ['email', 'firstname', 'lastname'];
        for (const r of records) {
          const missing = requiredFields.filter((f) => !r.properties[f] || r.properties[f]!.trim() === '');
          if (missing.length > 0) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: `Missing required fields: ${missing.join(', ')}`,
              currentValue: null,
              suggestedFix: `Fill in: ${missing.join(', ')}`,
            });
          }
        }
        break;
      }

      case 'inconsistent_formatting':
        severity = 'low';
        remediation = 'Standardize name casing to Title Case and trim whitespace. Consider a HubSpot workflow to auto-format on creation.';
        for (const r of records) {
          const issues: string[] = [];
          const first = r.properties.firstname;
          const last = r.properties.lastname;
          if (first && (first !== first.trim() || (first === first.toUpperCase() && first.length > 1) || (first === first.toLowerCase() && first.length > 1))) {
            issues.push(`First name "${first}" — should be title case`);
          }
          if (last && (last !== last.trim() || (last === last.toUpperCase() && last.length > 1) || (last === last.toLowerCase() && last.length > 1))) {
            issues.push(`Last name "${last}" — should be title case`);
          }
          if (issues.length > 0) {
            const correctFirst = first ? this.toTitleCase(first.trim()) : '';
            const correctLast = last ? this.toTitleCase(last.trim()) : '';
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: issues.join('; '),
              currentValue: [first, last].filter(Boolean).join(' '),
              suggestedFix: `Reformat to: ${[correctFirst, correctLast].filter(Boolean).join(' ')}`,
            });
          }
        }
        break;

      case 'suspected_junk':
        severity = 'critical';
        remediation = 'Review and delete confirmed junk/test records. Add CAPTCHA or honeypot fields to forms to prevent bot submissions.';
        for (const r of records) {
          const email = (r.properties.email || '').toLowerCase();
          const firstName = (r.properties.firstname || '').toLowerCase();
          const lastName = (r.properties.lastname || '').toLowerCase();
          const fullName = `${firstName} ${lastName}`.trim();
          const reasons: string[] = [];

          if (/^(test|fake|asdf|qwerty|xxx|abc|zzz|sample|demo|foo|bar)\d*@/i.test(email)) {
            reasons.push(`Test/fake email prefix: ${email}`);
          }
          if (/^(test|fake|asdf|qwerty|xxx|abc|zzz|sample|demo|foo|bar)\d*$/i.test(firstName) ||
              /^(test|fake|asdf|qwerty|xxx|abc|zzz|sample|demo|foo|bar)\d*$/i.test(lastName)) {
            reasons.push(`Test/fake name: "${fullName}"`);
          }
          // Random string detection: high consonant-to-vowel ratio
          if (firstName.length > 3 && this.looksRandom(firstName)) {
            reasons.push(`Name looks like random string: "${firstName}"`);
          }
          if (reasons.length > 0) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: reasons.join('; '),
              currentValue: email || fullName || null,
              suggestedFix: 'Verify if legitimate; delete if confirmed junk',
            });
          }
        }
        break;

      case 'role_based_emails':
        severity = 'medium';
        remediation = 'Role-based emails (info@, support@, etc.) should be excluded from marketing sends. Move to a separate list or flag in a property.';
        for (const r of records) {
          const email = (r.properties.email || '').toLowerCase().trim();
          if (email) {
            const localPart = email.split('@')[0];
            if (ROLE_BASED_PREFIXES.has(localPart)) {
              samples.push({
                id: r.id,
                name: this.getDisplayName(r, objectType),
                issue: `Role-based email: ${email}`,
                currentValue: email,
                suggestedFix: 'Exclude from marketing sends; try to obtain a personal email contact',
              });
            }
          }
        }
        break;

      case 'disposable_emails':
        severity = 'high';
        remediation = 'Block disposable email domains on forms using validation rules. Review existing records for legitimacy.';
        for (const r of records) {
          const email = (r.properties.email || '').toLowerCase().trim();
          if (email) {
            const domain = email.split('@')[1];
            if (domain && DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
              samples.push({
                id: r.id,
                name: this.getDisplayName(r, objectType),
                issue: `Disposable email domain: ${domain}`,
                currentValue: email,
                suggestedFix: 'Request a permanent email address or remove record if unresponsive',
              });
            }
          }
        }
        break;

      case 'domain_typos':
        severity = 'high';
        remediation = 'These email domains are likely typos of common providers. Correct them to restore deliverability.';
        for (const r of records) {
          const email = (r.properties.email || '').toLowerCase().trim();
          if (email) {
            const domain = email.split('@')[1];
            if (domain && COMMON_DOMAIN_TYPOS[domain]) {
              const corrected = email.replace(domain, COMMON_DOMAIN_TYPOS[domain]);
              samples.push({
                id: r.id,
                name: this.getDisplayName(r, objectType),
                issue: `Likely domain typo: @${domain} should be @${COMMON_DOMAIN_TYPOS[domain]}`,
                currentValue: email,
                suggestedFix: `Correct to: ${corrected}`,
              });
            }
          }
        }
        break;

      case 'sequential_test_records':
        severity = 'critical';
        remediation = 'These appear to be sequentially-created test records. Delete after confirming they are not legitimate.';
        {
          // Detect patterns like test1, test2, test3 or user_001, user_002
          const seqPattern = /^(.+?)(\d+)$/;
          const prefixGroups = new Map<string, CrmRecord[]>();
          for (const r of records) {
            const name = (r.properties.firstname || r.properties.name || '').toLowerCase().trim();
            const match = seqPattern.exec(name);
            if (match) {
              const prefix = match[1];
              if (!prefixGroups.has(prefix)) prefixGroups.set(prefix, []);
              prefixGroups.get(prefix)!.push(r);
            }
          }
          for (const [prefix, group] of prefixGroups) {
            if (group.length >= 3) {
              // Check if the numbers are roughly sequential
              const numbers = group.map((r) => {
                const m = seqPattern.exec((r.properties.firstname || r.properties.name || '').toLowerCase().trim());
                return m ? parseInt(m[2], 10) : 0;
              }).sort((a, b) => a - b);
              const isSequential = numbers.some((n, i) => i > 0 && n - numbers[i - 1] <= 2);
              if (isSequential) {
                for (const r of group) {
                  samples.push({
                    id: r.id,
                    name: this.getDisplayName(r, objectType),
                    issue: `Part of sequential test pattern "${prefix}N" (${group.length} records)`,
                    currentValue: r.properties.firstname || r.properties.name || null,
                    suggestedFix: 'Delete if confirmed as test data',
                  });
                }
              }
            }
          }
        }
        break;

      case 'bot_spam_patterns':
        severity = 'critical';
        remediation = 'These records show bot/spam indicators. Add CAPTCHA, honeypot fields, and rate limiting to forms.';
        for (const r of records) {
          const email = (r.properties.email || '').toLowerCase();
          const firstName = (r.properties.firstname || '');
          const lastName = (r.properties.lastname || '');
          const reasons: string[] = [];

          // Check for random string emails (high entropy)
          if (email) {
            const localPart = email.split('@')[0];
            if (localPart.length > 10 && this.looksRandom(localPart)) {
              reasons.push('Email local part looks auto-generated');
            }
          }
          // Disposable email domains (overlap with disposable check but from spam angle)
          if (email) {
            const domain = email.split('@')[1];
            if (domain && DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
              reasons.push(`Disposable email domain: ${domain}`);
            }
          }
          // Name is all same character or keyboard smash
          if (firstName && /^(.)\1{3,}$/i.test(firstName)) {
            reasons.push(`Repeated character name: "${firstName}"`);
          }
          // Very rapid creation (check for records created within seconds of each other — approximation)
          if (reasons.length > 0) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: reasons.join('; '),
              currentValue: email || `${firstName} ${lastName}`.trim() || null,
              suggestedFix: 'Verify legitimacy; delete if confirmed spam',
            });
          }
        }
        break;

      case 'data_entry_errors':
        severity = 'medium';
        remediation = 'Review these records for common data entry mistakes. Add field validation and dropdown fields where possible.';
        for (const r of records) {
          const issues: string[] = [];
          const fixes: string[] = [];

          // Transposed digits in phone
          const phone = r.properties.phone;
          if (phone) {
            const digits = phone.replace(/\D/g, '');
            // Can't detect transposition without comparison — flag suspicious patterns
            if (/(\d)\1{5,}/.test(digits)) {
              issues.push(`Suspicious phone (repeated digits): ${phone}`);
              fixes.push('Verify this phone number is correct');
            }
          }

          // Domain typos in email
          const email = (r.properties.email || '').toLowerCase().trim();
          if (email) {
            const domain = email.split('@')[1];
            if (domain && COMMON_DOMAIN_TYPOS[domain]) {
              issues.push(`Email domain typo: @${domain}`);
              fixes.push(`Correct to @${COMMON_DOMAIN_TYPOS[domain]}`);
            }
            // Spaces in email
            if (r.properties.email && r.properties.email.includes(' ')) {
              issues.push('Email contains spaces');
              fixes.push(`Correct to: ${r.properties.email.replace(/\s/g, '')}`);
            }
            // Multiple @ signs
            if ((r.properties.email || '').split('@').length > 2) {
              issues.push('Email contains multiple @ signs');
              fixes.push('Fix the email format');
            }
          }

          // Name has digits
          const firstName = r.properties.firstname || '';
          const lastName = r.properties.lastname || '';
          if (firstName && /\d/.test(firstName) && !/\d/.test(firstName.replace(/[^\d]/g, ''))) {
            issues.push(`First name contains digits: "${firstName}"`);
            fixes.push(`Remove digits: "${firstName.replace(/\d/g, '')}"`);
          }
          if (lastName && /\d/.test(lastName)) {
            issues.push(`Last name contains digits: "${lastName}"`);
            fixes.push(`Remove digits: "${lastName.replace(/\d/g, '')}"`);
          }

          if (issues.length > 0) {
            samples.push({
              id: r.id,
              name: this.getDisplayName(r, objectType),
              issue: issues.join('; '),
              currentValue: email || phone || null,
              suggestedFix: fixes.join('; '),
            });
          }
        }
        break;

      default:
        severity = 'low';
        remediation = 'Unknown check type.';
    }

    return {
      check,
      severity,
      count: samples.length,
      sampleRecords: samples.slice(0, 20),
      remediation: samples.length > 0
        ? remediation
        : `No issues found for "${check}".`,
    };
  }

  // ─── Trend Analysis ─────────────────────────────────────────────────────

  private analyzeTrends(records: CrmRecord[], duplicateGroups: Out['duplicateGroups']): Out['trendAnalysis'] {
    if (records.length === 0) return undefined;

    const now = Date.now();
    const dates = records
      .map((r) => new Date(r.createdAt).getTime())
      .filter((t) => !isNaN(t) && t > 0)
      .sort((a, b) => a - b);

    if (dates.length === 0) return undefined;

    const oldest = new Date(dates[0]).toISOString();
    const newest = new Date(dates[dates.length - 1]).toISOString();

    // Age distribution
    const msPerDay = 1000 * 60 * 60 * 24;
    let last30 = 0, last90 = 0, last365 = 0, older = 0;
    for (const t of dates) {
      const age = (now - t) / msPerDay;
      if (age <= 30) last30++;
      else if (age <= 90) last90++;
      else if (age <= 365) last365++;
      else older++;
    }

    // Estimate duplicate creation rate: what % of records created in last 90 days are in dup groups
    let dupCreationRate: string | null = null;
    if (last30 + last90 > 10) {
      const recentIds = new Set(
        records
          .filter((r) => {
            const t = new Date(r.createdAt).getTime();
            return !isNaN(t) && (now - t) / msPerDay <= 90;
          })
          .map((r) => r.id),
      );
      const recentDups = duplicateGroups.reduce((count, g) => {
        return count + g.records.filter((rec) => recentIds.has(rec.id)).length;
      }, 0);
      const rate = recentIds.size > 0 ? Math.round((recentDups / recentIds.size) * 100) : 0;
      if (rate > 0) {
        dupCreationRate = `~${rate}% of records created in the last 90 days appear in duplicate groups — ${rate > 15 ? 'duplicates are being created at a concerning rate' : 'moderate duplicate creation rate'}`;
      } else {
        dupCreationRate = 'No duplicates detected among recently created records';
      }
    }

    // Estimate data decay: what % of records older than outdatedDays have no recent activity
    let decayRate: string | null = null;
    const staleCount = records.filter((r) => {
      const lastMod = r.properties.notes_last_updated || r.properties.lastmodifieddate;
      if (!lastMod) return true;
      return (now - new Date(lastMod).getTime()) / msPerDay > 180;
    }).length;
    if (records.length > 20) {
      const pct = Math.round((staleCount / records.length) * 100);
      decayRate = `${pct}% of scanned records have had no activity in 180+ days — ${pct > 50 ? 'significant data decay; consider a re-engagement campaign' : pct > 25 ? 'moderate decay; schedule periodic review' : 'data is relatively fresh'}`;
    }

    return {
      estimatedDuplicateCreationRate: dupCreationRate,
      estimatedDataDecayRate: decayRate,
      oldestRecord: oldest,
      newestRecord: newest,
      recordAgeDistribution: {
        last30Days: last30,
        last90Days: last90,
        last365Days: last365,
        older,
      },
    };
  }

  // ─── String Matching Utilities ──────────────────────────────────────────

  private levenshteinSimilarity(a: string, b: string): number {
    if (a === b) return 1;
    const longer = a.length >= b.length ? a : b;
    const shorter = a.length >= b.length ? b : a;
    if (longer.length === 0) return 1;
    return (longer.length - this.levenshtein(longer, shorter)) / longer.length;
  }

  private levenshtein(a: string, b: string): number {
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;

    // Optimized single-row implementation
    let prev = new Array(b.length + 1);
    let curr = new Array(b.length + 1);

    for (let j = 0; j <= b.length; j++) prev[j] = j;

    for (let i = 1; i <= a.length; i++) {
      curr[0] = i;
      for (let j = 1; j <= b.length; j++) {
        if (a[i - 1] === b[j - 1]) {
          curr[j] = prev[j - 1];
        } else {
          curr[j] = 1 + Math.min(prev[j - 1], prev[j], curr[j - 1]);
        }
      }
      [prev, curr] = [curr, prev];
    }
    return prev[b.length];
  }

  /**
   * Soundex phonetic encoding for name matching.
   * Returns a 4-character code like "S530".
   */
  private soundex(str: string): string {
    const s = str.toUpperCase().replace(/[^A-Z]/g, '');
    if (s.length === 0) return '0000';

    const map: Record<string, string> = {
      B: '1', F: '1', P: '1', V: '1',
      C: '2', G: '2', J: '2', K: '2', Q: '2', S: '2', X: '2', Z: '2',
      D: '3', T: '3',
      L: '4',
      M: '5', N: '5',
      R: '6',
    };

    let result = s[0];
    let lastCode = map[s[0]] || '';

    for (let i = 1; i < s.length && result.length < 4; i++) {
      const code = map[s[i]] || '';
      if (code && code !== lastCode) {
        result += code;
      }
      lastCode = code || lastCode;
    }

    return (result + '000').slice(0, 4);
  }

  /**
   * Token-based similarity: split into tokens, sort, compare.
   * Handles "John Smith" vs "Smith John".
   */
  private tokenSimilarity(a: string, b: string): number {
    const tokensA = a.toLowerCase().split(/\s+/).filter(Boolean).sort();
    const tokensB = b.toLowerCase().split(/\s+/).filter(Boolean).sort();

    if (tokensA.length === 0 || tokensB.length === 0) return 0;
    if (tokensA.join(' ') === tokensB.join(' ')) return 1.0;

    // Jaccard-like: count matching tokens
    let matchCount = 0;
    const usedB = new Set<number>();
    for (const tA of tokensA) {
      for (let j = 0; j < tokensB.length; j++) {
        if (usedB.has(j)) continue;
        if (tA === tokensB[j] || this.levenshteinSimilarity(tA, tokensB[j]) >= 0.85) {
          matchCount++;
          usedB.add(j);
          break;
        }
      }
    }
    return matchCount / Math.max(tokensA.length, tokensB.length);
  }

  // ─── Normalization Utilities ────────────────────────────────────────────

  private normalizeEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!local || !domain) return email;
    // Strip dots and plus-addressing for gmail-style normalization
    let normalizedLocal = local.split('+')[0];
    if (domain === 'gmail.com' || domain === 'googlemail.com') {
      normalizedLocal = normalizedLocal.replace(/\./g, '');
    }
    const normalizedDomain = domain === 'googlemail.com' ? 'gmail.com' : domain;
    return `${normalizedLocal}@${normalizedDomain}`;
  }

  private normalizeName(name: string): string {
    return name
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // strip accents
      .replace(/[^a-z0-9\s]/g, '') // remove special chars
      .replace(/\s+/g, ' ')
      .trim();
  }

  private normalizeCompanyName(name: string): string {
    return name
      .toLowerCase()
      .replace(COMPANY_SUFFIXES, '')
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Strip all non-digits from a phone number. */
  private normalizePhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    // Strip leading 1 for US numbers with country code
    if (digits.length === 11 && digits.startsWith('1')) {
      return digits.slice(1);
    }
    return digits;
  }

  /** Check if two equal-length digit strings differ only by a single adjacent transposition. */
  private isTransposition(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diffCount = 0;
    let diffIndex = -1;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        diffCount++;
        if (diffCount === 1) diffIndex = i;
        if (diffCount > 2) return false;
      }
    }
    if (diffCount !== 2) return false;
    // Check if it's a swap of adjacent characters
    return (
      a[diffIndex] === b[diffIndex + 1] &&
      a[diffIndex + 1] === b[diffIndex]
    );
  }

  /** Heuristic: does this string look like random characters? */
  private looksRandom(str: string): boolean {
    const cleaned = str.toLowerCase().replace(/[^a-z]/g, '');
    if (cleaned.length < 4) return false;
    const vowels = cleaned.replace(/[^aeiou]/g, '').length;
    const ratio = vowels / cleaned.length;
    // English typically has ~35-40% vowels; random strings tend to be <15% or >60%
    if (ratio < 0.12 || ratio > 0.65) return true;
    // Check for long consonant runs (3+ consonants in a row is unusual)
    if (/[^aeiou]{5,}/.test(cleaned)) return true;
    return false;
  }

  private toTitleCase(str: string): string {
    return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase());
  }

  // ─── Display Helpers ────────────────────────────────────────────────────

  private getFullName(r: CrmRecord, objectType: string): string {
    if (objectType === 'companies') return (r.properties.name || '').trim();
    if (objectType === 'deals') return (r.properties.dealname || '').trim();
    return [r.properties.firstname, r.properties.lastname].filter(Boolean).join(' ').trim();
  }

  private getDisplayName(r: CrmRecord, objectType: string): string {
    return this.getFullName(r, objectType) || r.properties.email || `Record ${r.id}`;
  }

  // ─── Recommendations Generator ──────────────────────────────────────────

  private generateRecommendations(
    dupes: Out['duplicateGroups'],
    issues: Out['dataIssues'],
    dupRate: number,
    missingRate: number,
    avgCompleteness: number,
    totalScanned: number,
  ): string[] {
    const recs: string[] = [];

    // Duplicate recommendations
    if (dupRate > 15) {
      recs.push(`Critical: ${dupRate}% duplicate rate across ${totalScanned} records. Implement dedup rules on record creation and schedule weekly merge reviews.`);
    } else if (dupRate > 5) {
      recs.push(`${dupes.length} duplicate groups found (${dupRate}% rate). Review the suggested primary records and merge duplicates.`);
    } else if (dupes.length > 0) {
      recs.push(`${dupes.length} potential duplicate groups detected. Review when convenient.`);
    }

    // Missing data recommendations
    if (missingRate > 30) {
      recs.push(`${missingRate}% of records have missing key fields. Add required field validation to all forms and import templates.`);
    } else if (missingRate > 10) {
      recs.push(`${missingRate}% records missing key data. Consider progressive profiling on forms to collect missing information.`);
    }

    // Completeness
    if (avgCompleteness < 50) {
      recs.push(`Average data completeness is only ${avgCompleteness}%. Run an enrichment campaign to fill in missing fields.`);
    } else if (avgCompleteness < 75) {
      recs.push(`Average data completeness is ${avgCompleteness}%. There is room for improvement — consider data enrichment.`);
    }

    // Specific issue type recommendations
    const domainTypos = issues.find((i) => i.check === 'domain_typos');
    if (domainTypos && domainTypos.count > 0) {
      const topTypo = domainTypos.sampleRecords[0];
      recs.push(`${domainTypos.count} contacts have email domain typos (e.g., "${topTypo?.currentValue}"). Bulk-correct these to restore email deliverability.`);
    }

    const disposable = issues.find((i) => i.check === 'disposable_emails');
    if (disposable && disposable.count > 0) {
      recs.push(`${disposable.count} contacts use disposable email addresses. Block these domains on intake forms.`);
    }

    const junk = issues.find((i) => i.check === 'suspected_junk');
    if (junk && junk.count > 0) {
      recs.push(`${junk.count} suspected junk/test records detected. Review and purge to keep your CRM clean.`);
    }

    const sequential = issues.find((i) => i.check === 'sequential_test_records');
    if (sequential && sequential.count > 0) {
      recs.push(`${sequential.count} sequential test records found (e.g., test1, test2, test3). Delete after confirming they are not legitimate.`);
    }

    const roleBased = issues.find((i) => i.check === 'role_based_emails');
    if (roleBased && roleBased.count > 0) {
      recs.push(`${roleBased.count} role-based emails (info@, support@, etc.). Exclude from marketing sends and try to obtain personal contacts.`);
    }

    const outdated = issues.find((i) => i.check === 'outdated_records');
    if (outdated && outdated.count > 0) {
      recs.push(`${outdated.count} stale records with no recent activity. Launch a re-engagement campaign or archive.`);
    }

    if (recs.length === 0) {
      recs.push('Data quality looks healthy. Maintain with regular audits (monthly recommended).');
    }

    return recs;
  }
}

export default new DedupDataQualitySkill();
