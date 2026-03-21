import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

// ─── Constants ──────────────────────────────────────────────────────────────

/** Words/phrases that commonly trigger spam filters. Case-insensitive matching. */
const SPAM_TRIGGER_WORDS: readonly string[] = [
  'free', 'act now', 'urgent', 'limited time', 'click here', 'buy now',
  'no obligation', 'risk free', 'winner', 'congratulations', 'guarantee',
  'no cost', 'cash bonus', 'double your', 'earn extra', 'fast cash',
  'million dollars', 'order now', 'special promotion', 'this isn\'t spam',
  'what are you waiting for', 'apply now', 'offer expires', 'don\'t delete',
  'increase your', 'incredible deal', 'lowest price', 'once in a lifetime',
  'one time', 'prize', 'satisfaction guaranteed', 'unsecured', 'while supplies last',
  '100% free', '100% satisfied', 'additional income', 'be your own boss',
  'credit card required', 'no strings attached', 'dear friend',
] as const;

/** Known valid HubSpot default contact properties that personalization tokens can reference. */
const KNOWN_HUBSPOT_CONTACT_PROPERTIES: ReadonlySet<string> = new Set([
  'firstname', 'lastname', 'email', 'phone', 'company', 'jobtitle',
  'city', 'state', 'country', 'address', 'zip', 'website',
  'lifecyclestage', 'hs_lead_status', 'industry', 'annualrevenue',
  'numberofemployees', 'lastmodifieddate', 'createdate', 'hubspot_owner_id',
  'recent_deal_amount', 'recent_deal_close_date', 'num_associated_deals',
  'hs_email_domain', 'hs_persona', 'mobilephone', 'fax',
  'salutation', 'date_of_birth', 'hs_language',
]);

const MAX_CADENCE_DAYS = 45;
const MAX_SAFE_DAILY_SEND_LIMIT = 200;
const MIN_SEND_WINDOW_HOURS = 4;
const MIN_STEP_DELAY_DAYS = 1;
const MAX_STEP_GAP_DAYS = 14;
const MAX_LINKS_PER_EMAIL = 3;
const MAX_SUBJECT_LENGTH = 80;
const DAY_NAMES = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
const WEEKEND_DAYS: ReadonlySet<string> = new Set(['SAT', 'SUN']);

// ─── Schemas ────────────────────────────────────────────────────────────────

const SendWindowSchema = z.object({
  startHour: z.number().int().min(0).max(23).default(8),
  endHour: z.number().int().min(0).max(23).default(17),
  timezone: z.string().default('America/New_York'),
  days: z.array(z.enum(DAY_NAMES)).default(['MON', 'TUE', 'WED', 'THU', 'FRI']),
});

const AbVariantSchema = z.object({
  subject: z.string().optional(),
  body: z.string().optional(),
  splitPercentage: z.number().min(10).max(90).default(50),
});

const EmailStepSchema = z.object({
  subject: z.string().min(1).describe('Email subject line (supports personalization tokens like {{firstname}})'),
  body: z.string().min(1).describe('Email body (HTML supported, use personalization tokens)'),
  delayDays: z.number().int().min(0).max(90).describe('Days to wait before sending this step (cumulative from cadence start)'),
  sendWindow: SendWindowSchema.optional().describe('Send window for this step'),
  abVariant: AbVariantSchema.optional().describe('A/B test variant for this step'),
});

const TaskStepSchema = z.object({
  type: z.enum(['call', 'linkedin_connect', 'linkedin_message', 'manual_email', 'custom']),
  title: z.string().min(1).describe('Task title'),
  notes: z.string().optional().describe('Instructions for the rep'),
  delayDays: z.number().int().min(0).max(90).describe('Days to wait before this task (cumulative from cadence start)'),
  priority: z.enum(['high', 'medium', 'low']).default('medium'),
});

const SettingsSchema = z.object({
  sendFromOwner: z.boolean().default(true).describe('Send from contact owner'),
  unsubscribeLink: z.boolean().default(true).describe('Include unsubscribe link'),
  physicalAddress: z.string().optional().describe('Physical mailing address for CAN-SPAM compliance'),
  replyHandling: z.enum(['stop_sequence', 'continue', 'move_to_step']).default('stop_sequence'),
  bounceHandling: z.enum(['stop_sequence', 'skip_step']).default('stop_sequence'),
  meetingBookedAction: z.enum(['stop_sequence', 'continue']).default('stop_sequence'),
  dailySendLimit: z.number().int().min(1).max(500).default(50),
  throttlePerHour: z.number().int().min(1).max(100).default(20),
});

const EnrollmentCriteriaSchema = z.object({
  listIds: z.array(z.string()).optional().describe('Contact list IDs to auto-enroll'),
  estimatedListSize: z.number().int().optional().describe('Estimated total contacts across lists (for volume warnings)'),
  filters: z.array(z.object({
    property: z.string(),
    operator: z.string(),
    value: z.string(),
  })).optional().describe('Property-based enrollment filters'),
});

const Input = z.object({
  name: z.string().min(1).describe('Cadence/sequence name'),
  description: z.string().optional().describe('Cadence description and purpose'),
  persona: z.string().optional().describe('Target persona (e.g., "VP of Sales at mid-market SaaS")'),
  emailSteps: z.array(EmailStepSchema).min(1).max(15).describe('Email steps in the cadence'),
  taskSteps: z.array(TaskStepSchema).optional().describe('Manual task steps (calls, LinkedIn, etc.)'),
  settings: SettingsSchema.optional(),
  enrollmentCriteria: EnrollmentCriteriaSchema.optional(),
  dryRun: z.boolean().default(false).describe('Preview the cadence without creating it — returns timeline, compliance report, and deliverability score'),
  weekendSendIntentional: z.boolean().default(false).describe('Acknowledge that weekend sends are intentional'),
});
type In = z.infer<typeof Input>;

// ─── Output types ───────────────────────────────────────────────────────────

const TimelineEntrySchema = z.object({
  day: z.number(),
  type: z.enum(['email', 'call', 'linkedin_connect', 'linkedin_message', 'manual_email', 'custom']),
  label: z.string(),
  abTest: z.boolean().optional(),
});

const ComplianceReportSchema = z.object({
  canSpam: z.object({
    pass: z.boolean(),
    unsubscribeLinkPresent: z.boolean(),
    physicalAddressPresent: z.boolean(),
    honestSubjectLines: z.boolean(),
    senderIdentityClear: z.boolean(),
    issues: z.array(z.string()),
  }),
  gdpr: z.object({
    pass: z.boolean(),
    issues: z.array(z.string()),
  }),
});

const DeliverabilityReportSchema = z.object({
  overallScore: z.number().min(0).max(100).describe('0 = very high risk, 100 = excellent'),
  subjectLineFlags: z.array(z.string()),
  bodyFlags: z.array(z.string()),
  personalizationFlags: z.array(z.string()),
  cadenceFlags: z.array(z.string()),
  enrollmentFlags: z.array(z.string()),
  sendWindowFlags: z.array(z.string()),
});

const Output = z.object({
  sequenceId: z.string().describe('HubSpot sequence ID, or "dry-run" if dryRun=true'),
  name: z.string(),
  status: z.string(),
  dryRun: z.boolean(),
  totalSteps: z.number(),
  emailSteps: z.number(),
  taskSteps: z.number(),
  estimatedDuration: z.string(),
  estimatedCompletionDays: z.number().optional().describe('If enrollment volume known, days to send to all contacts'),
  timeline: z.array(TimelineEntrySchema),
  compliance: ComplianceReportSchema,
  deliverability: DeliverabilityReportSchema,
  portalUrl: z.string(),
});
type Out = z.infer<typeof Output>;

// ─── Helpers ────────────────────────────────────────────────────────────────

type Warning = string;
type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

/** Extract all {{token}} references from a string. */
function extractTokens(text: string): string[] {
  const matches = text.match(/\{\{([^}]+)\}\}/g);
  if (!matches) return [];
  return matches.map((m) => m.replace(/\{\{|\}\}/g, '').trim().toLowerCase());
}

/** Check if a token has a fallback (e.g., {{firstname|"there"}}). */
function tokenHasFallback(text: string, token: string): boolean {
  const pattern = new RegExp(`\\{\\{\\s*${token}\\s*\\|`, 'i');
  return pattern.test(text);
}

/** Count href links in HTML/text content. */
function countLinks(html: string): number {
  const hrefMatches = html.match(/href\s*=/gi);
  const bareUrlMatches = html.match(/https?:\/\/[^\s"'<>]+/gi);
  // Deduplicate: hrefs already contain URLs, so take the larger count
  return Math.max(hrefMatches?.length ?? 0, bareUrlMatches?.length ?? 0);
}

/** Rough check for excessive caps: >30% uppercase letters in a string of 10+ alpha chars. */
function hasExcessiveCaps(text: string): boolean {
  const alpha = text.replace(/[^a-zA-Z]/g, '');
  if (alpha.length < 10) return false;
  const upper = alpha.replace(/[^A-Z]/g, '').length;
  return upper / alpha.length > 0.3;
}

/** Check for excessive punctuation (3+ consecutive ! or ?). */
function hasExcessivePunctuation(text: string): boolean {
  return /[!?]{3,}/.test(text);
}

/** Estimate image-to-text ratio: count <img> tags vs plain text character length. */
function estimateImageToTextRatio(html: string): { images: number; textLength: number; ratio: string } {
  const images = (html.match(/<img[\s>]/gi) || []).length;
  const textOnly = html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const textLength = textOnly.length;
  if (textLength === 0 && images > 0) return { images, textLength, ratio: 'image-only' };
  if (images === 0) return { images, textLength, ratio: 'text-only' };
  return { images, textLength, ratio: `${images}img/${textLength}chars` };
}

/** Validate an IANA timezone string using Intl. */
function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ─── Core analysis functions ────────────────────────────────────────────────

function analyzeSpamScore(
  emailSteps: In['emailSteps'],
): { score: number; subjectFlags: string[]; bodyFlags: string[] } {
  const subjectFlags: string[] = [];
  const bodyFlags: string[] = [];
  let penalty = 0;

  for (let i = 0; i < emailSteps.length; i++) {
    const step = emailSteps[i];
    const stepLabel = `Step ${i + 1}`;

    // Subject analysis
    const subjectLower = step.subject.toLowerCase();
    for (const trigger of SPAM_TRIGGER_WORDS) {
      if (subjectLower.includes(trigger)) {
        subjectFlags.push(`${stepLabel}: subject contains spam trigger "${trigger}"`);
        penalty += 8;
      }
    }
    if (hasExcessiveCaps(step.subject)) {
      subjectFlags.push(`${stepLabel}: subject has excessive capitalization`);
      penalty += 10;
    }
    if (hasExcessivePunctuation(step.subject)) {
      subjectFlags.push(`${stepLabel}: subject has excessive punctuation (!!!)`);
      penalty += 7;
    }
    if (step.subject.length > MAX_SUBJECT_LENGTH) {
      subjectFlags.push(`${stepLabel}: subject is ${step.subject.length} chars (>${MAX_SUBJECT_LENGTH} may get truncated)`);
      penalty += 3;
    }

    // Body analysis
    const bodyLower = step.body.toLowerCase();
    for (const trigger of SPAM_TRIGGER_WORDS) {
      if (bodyLower.includes(trigger)) {
        bodyFlags.push(`${stepLabel}: body contains spam trigger "${trigger}"`);
        penalty += 5;
      }
    }
    if (hasExcessiveCaps(step.body)) {
      bodyFlags.push(`${stepLabel}: body has excessive capitalization`);
      penalty += 6;
    }

    const imgRatio = estimateImageToTextRatio(step.body);
    if (imgRatio.ratio === 'image-only') {
      bodyFlags.push(`${stepLabel}: body is image-only with no text — very high spam risk`);
      penalty += 20;
    } else if (imgRatio.images > 0 && imgRatio.textLength < 200) {
      bodyFlags.push(`${stepLabel}: body has ${imgRatio.images} image(s) but only ${imgRatio.textLength} chars of text — poor image-to-text ratio`);
      penalty += 10;
    }

    const linkCount = countLinks(step.body);
    if (linkCount > MAX_LINKS_PER_EMAIL) {
      bodyFlags.push(`${stepLabel}: body has ${linkCount} links (>${MAX_LINKS_PER_EMAIL} increases spam risk)`);
      penalty += 5 * (linkCount - MAX_LINKS_PER_EMAIL);
    }

    // A/B variant checks
    if (step.abVariant) {
      if (step.abVariant.subject) {
        const abSubjectLower = step.abVariant.subject.toLowerCase();
        for (const trigger of SPAM_TRIGGER_WORDS) {
          if (abSubjectLower.includes(trigger)) {
            subjectFlags.push(`${stepLabel} (B variant): subject contains spam trigger "${trigger}"`);
            penalty += 8;
          }
        }
      }
      if (step.abVariant.body) {
        const abBodyLower = step.abVariant.body.toLowerCase();
        for (const trigger of SPAM_TRIGGER_WORDS) {
          if (abBodyLower.includes(trigger)) {
            bodyFlags.push(`${stepLabel} (B variant): body contains spam trigger "${trigger}"`);
            penalty += 5;
          }
        }
      }
    }
  }

  // Clamp score: 100 = pristine, 0 = spam disaster
  const score = Math.max(0, Math.min(100, 100 - penalty));
  return { score, subjectFlags, bodyFlags };
}

function analyzePersonalization(
  emailSteps: In['emailSteps'],
): { flags: Warning[] } {
  const flags: Warning[] = [];

  for (let i = 0; i < emailSteps.length; i++) {
    const step = emailSteps[i];
    const stepLabel = `Step ${i + 1}`;
    const allText = step.subject + ' ' + step.body;
    const tokens = extractTokens(allText);

    // First email should have personalization
    if (i === 0 && tokens.length === 0) {
      flags.push(`${stepLabel}: first email has no personalization tokens — significantly reduces open/reply rates`);
    }

    for (const token of tokens) {
      // Strip any fallback portion for property name check
      const propertyName = token.split('|')[0].trim();
      if (!KNOWN_HUBSPOT_CONTACT_PROPERTIES.has(propertyName)) {
        flags.push(`${stepLabel}: token "{{${propertyName}}}" does not map to a known default HubSpot contact property — verify it exists as a custom property`);
      }
      if (!tokenHasFallback(allText, propertyName)) {
        flags.push(`${stepLabel}: token "{{${propertyName}}}" has no fallback value — use {{${propertyName}|"fallback"}} to avoid blank inserts`);
      }
    }

    // Check A/B variant tokens too
    if (step.abVariant) {
      const abText = (step.abVariant.subject || '') + ' ' + (step.abVariant.body || '');
      const abTokens = extractTokens(abText);
      for (const token of abTokens) {
        const propertyName = token.split('|')[0].trim();
        if (!KNOWN_HUBSPOT_CONTACT_PROPERTIES.has(propertyName)) {
          flags.push(`${stepLabel} (B variant): token "{{${propertyName}}}" not a known default property`);
        }
        if (!tokenHasFallback(abText, propertyName)) {
          flags.push(`${stepLabel} (B variant): token "{{${propertyName}}}" has no fallback`);
        }
      }
    }
  }

  return { flags };
}

function analyzeCadenceBestPractices(
  input: In,
  sortedDelays: number[],
): Warning[] {
  const flags: Warning[] = [];
  const maxDelay = sortedDelays[sortedDelays.length - 1] ?? 0;
  const taskSteps = input.taskSteps ?? [];
  const settings = input.settings;
  const dailyLimit = settings?.dailySendLimit ?? 50;

  // Total cadence duration
  if (maxDelay > MAX_CADENCE_DAYS) {
    flags.push(`Cadence spans ${maxDelay} days — exceeds recommended ${MAX_CADENCE_DAYS}-day max. Long cadences see sharply declining engagement after week 6.`);
  }

  // Step spacing
  for (let i = 1; i < sortedDelays.length; i++) {
    const gap = sortedDelays[i] - sortedDelays[i - 1];
    if (gap < MIN_STEP_DELAY_DAYS && sortedDelays[i] !== sortedDelays[i - 1]) {
      flags.push(`Steps on day ${sortedDelays[i - 1]} and day ${sortedDelays[i]} are less than ${MIN_STEP_DELAY_DAYS} day apart — contacts will feel bombarded`);
    }
    if (gap > MAX_STEP_GAP_DAYS) {
      flags.push(`${gap}-day gap between day ${sortedDelays[i - 1]} and day ${sortedDelays[i]} — momentum is lost after ${MAX_STEP_GAP_DAYS} days without contact`);
    }
  }

  // Same-day collision (two different steps on the exact same day)
  const dayCounts = new Map<number, number>();
  for (const d of sortedDelays) {
    dayCounts.set(d, (dayCounts.get(d) ?? 0) + 1);
  }
  for (const [day, count] of dayCounts) {
    if (count > 1) {
      flags.push(`Day ${day} has ${count} steps scheduled — contacts should not receive multiple touches on the same day`);
    }
  }

  // No manual touchpoints
  if (taskSteps.length === 0) {
    flags.push('Cadence has no manual touchpoints (calls, LinkedIn). Multi-channel cadences significantly outperform email-only sequences.');
  }

  // A/B test on step 1 without volume context
  if (input.emailSteps[0].abVariant) {
    const estimatedVolume = input.enrollmentCriteria?.estimatedListSize;
    if (!estimatedVolume || estimatedVolume < 200) {
      flags.push('A/B test on step 1 with insufficient or unknown volume — need at least ~200 contacts per variant for statistically meaningful results');
    }
  }

  // Daily send limit
  if (dailyLimit > MAX_SAFE_DAILY_SEND_LIMIT) {
    flags.push(`Daily send limit of ${dailyLimit} exceeds ${MAX_SAFE_DAILY_SEND_LIMIT} — high risk of deliverability degradation, ISP throttling, and domain reputation damage`);
  }

  return flags;
}

function analyzeSendWindows(
  input: In,
): Warning[] {
  const flags: Warning[] = [];

  for (let i = 0; i < input.emailSteps.length; i++) {
    const step = input.emailSteps[i];
    const stepLabel = `Step ${i + 1}`;

    if (!step.sendWindow) continue;

    const { startHour, endHour, timezone, days } = step.sendWindow;

    // endHour must be > startHour
    if (endHour <= startHour) {
      flags.push(`${stepLabel}: send window endHour (${endHour}) must be greater than startHour (${startHour})`);
    }

    // Valid timezone
    if (!isValidTimezone(timezone)) {
      flags.push(`${stepLabel}: timezone "${timezone}" is not a valid IANA timezone`);
    }

    // Window too narrow
    const windowHours = endHour - startHour;
    if (windowHours > 0 && windowHours < MIN_SEND_WINDOW_HOURS) {
      flags.push(`${stepLabel}: send window is only ${windowHours} hours — less than ${MIN_SEND_WINDOW_HOURS} hours may cause sends to queue and delay`);
    }

    // Weekend sends
    const hasWeekendDays = days.some((d) => WEEKEND_DAYS.has(d));
    if (hasWeekendDays && !input.weekendSendIntentional) {
      flags.push(`${stepLabel}: includes weekend send days (${days.filter((d) => WEEKEND_DAYS.has(d)).join(', ')}) — B2B emails sent on weekends typically see 30-50% lower open rates. Set weekendSendIntentional=true to acknowledge.`);
    }
  }

  return flags;
}

function analyzeEnrollment(
  input: In,
): Warning[] {
  const flags: Warning[] = [];
  const dailyLimit = input.settings?.dailySendLimit ?? 50;
  const estimatedVolume = input.enrollmentCriteria?.estimatedListSize;

  if (estimatedVolume && estimatedVolume > dailyLimit) {
    const daysToComplete = Math.ceil(estimatedVolume / dailyLimit);
    flags.push(
      `Estimated ${estimatedVolume} contacts with daily limit of ${dailyLimit} — will take ~${daysToComplete} days to enroll everyone. ` +
      `Last contacts won't receive step 1 until day ${daysToComplete}.`
    );
  }

  if (estimatedVolume && estimatedVolume > 5000) {
    flags.push(
      `Large enrollment volume (${estimatedVolume}). Consider segmenting into smaller, more targeted lists for better deliverability and response rates.`
    );
  }

  return flags;
}

function analyzeCompliance(
  input: In,
): z.infer<typeof ComplianceReportSchema> {
  const settings = input.settings;
  const canSpamIssues: string[] = [];
  const gdprIssues: string[] = [];

  // Unsubscribe
  const unsubPresent = settings?.unsubscribeLink !== false;
  if (!unsubPresent) {
    canSpamIssues.push('Unsubscribe link is disabled — CAN-SPAM requires a clear opt-out mechanism in every commercial email');
  }

  // Also check if the body content has an unsubscribe reference even when the setting is on
  // (belt and suspenders)
  const hasBodyUnsub = input.emailSteps.some((s) =>
    /unsubscribe|opt.?out|manage\s*preferences/i.test(s.body)
  );
  if (unsubPresent && !hasBodyUnsub) {
    // Not a hard failure — HubSpot adds it via setting — but worth noting
    canSpamIssues.push('No unsubscribe language found in email body text. HubSpot will append one via settings, but an in-body unsubscribe link is a best practice.');
  }

  // Physical address
  const physicalAddress = settings?.physicalAddress;
  const hasAddressInBody = input.emailSteps.some((s) =>
    /\d+\s+\w+\s+(st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|ln|lane|way|ct|court)/i.test(s.body) ||
    /p\.?o\.?\s*box/i.test(s.body)
  );
  const physicalAddressPresent = !!physicalAddress || hasAddressInBody;
  if (!physicalAddressPresent) {
    canSpamIssues.push('No physical mailing address found — CAN-SPAM requires a valid physical postal address in commercial emails. Set settings.physicalAddress or include one in the email body.');
  }

  // Honest subject lines — check for RE:/FW: prefixes that fake conversation threads
  const deceptiveSubjects = input.emailSteps.filter((s) =>
    /^(re|fw|fwd)\s*:/i.test(s.subject.trim())
  );
  const honestSubjectLines = deceptiveSubjects.length === 0;
  if (!honestSubjectLines) {
    canSpamIssues.push('Subject line(s) begin with "RE:" or "FW:" to simulate a reply/forward — CAN-SPAM prohibits deceptive subject lines');
  }

  // Sender identity
  const senderIdentityClear = settings?.sendFromOwner !== false;
  if (!senderIdentityClear) {
    canSpamIssues.push('sendFromOwner is disabled — ensure the "From" name and address clearly identify the sender');
  }

  // GDPR
  if (!unsubPresent) {
    gdprIssues.push('No opt-out mechanism — GDPR requires easy withdrawal of consent');
  }
  // GDPR generally requires legitimate interest or consent basis for cold outreach
  gdprIssues.push(
    'Cold email outreach to EU contacts requires a lawful basis (legitimate interest or consent). Ensure your enrollment lists have been vetted for GDPR compliance.'
  );

  return {
    canSpam: {
      pass: canSpamIssues.length === 0,
      unsubscribeLinkPresent: unsubPresent,
      physicalAddressPresent,
      honestSubjectLines,
      senderIdentityClear,
      issues: canSpamIssues,
    },
    gdpr: {
      pass: gdprIssues.length <= 1, // The standing advisory doesn't count as a failure
      issues: gdprIssues,
    },
  };
}

function buildTimeline(
  emailSteps: In['emailSteps'],
  taskSteps: In['taskSteps'],
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];

  for (let i = 0; i < emailSteps.length; i++) {
    const step = emailSteps[i];
    entries.push({
      day: step.delayDays,
      type: 'email',
      label: `Email: "${step.subject}"${step.abVariant ? ' [A/B Test]' : ''}`,
      abTest: !!step.abVariant || undefined,
    });
  }

  for (const task of taskSteps ?? []) {
    entries.push({
      day: task.delayDays,
      type: task.type,
      label: `${task.type.replace(/_/g, ' ')}: "${task.title}"`,
    });
  }

  entries.sort((a, b) => a.day - b.day || a.type.localeCompare(b.type));
  return entries;
}

function validateStepOrdering(
  allDelays: number[],
): Warning[] {
  const flags: Warning[] = [];
  const sorted = [...allDelays].sort((a, b) => a - b);

  // Check that email-specific delays are monotonically increasing (authors shouldn't scramble order)
  for (let i = 1; i < allDelays.length; i++) {
    if (allDelays[i] < allDelays[i - 1]) {
      flags.push(
        `Steps are not in chronological order: step ${i + 1} (day ${allDelays[i]}) comes before step ${i} (day ${allDelays[i - 1]}) in the array. Reorder steps by delay for clarity.`
      );
      break; // One warning is enough
    }
  }

  return flags;
}

// ─── Skill ──────────────────────────────────────────────────────────────────

class ColdEmailCadenceSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'cold_email_cadence',
    description:
      'Create production-grade multi-step cold email cadences (sequences) in HubSpot Sales Hub. ' +
      'Includes deliverability pre-flight checks, CAN-SPAM/GDPR compliance validation, ' +
      'personalization token verification, cadence best-practice analysis, and a 0-100 spam risk score. ' +
      'Use dryRun=true to preview the full cadence structure without creating anything.',
    hub: 'sales',
    requiredScopes: ['sales-email-read', 'crm.objects.contacts.read'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'high',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let reqs = 0;
    const portalId = process.env.HUBSPOT_PORTAL_ID || 'unknown';

    // ── Gather all delays for analysis ────────────────────────────────────
    const emailDelays = input.emailSteps.map((s) => s.delayDays);
    const taskDelays = (input.taskSteps ?? []).map((s) => s.delayDays);
    const allDelays = [...emailDelays, ...taskDelays];
    const sortedDelays = [...allDelays].sort((a, b) => a - b);
    const maxDelay = sortedDelays[sortedDelays.length - 1] ?? 0;
    const durationWeeks = Math.ceil(maxDelay / 7);
    const emailCount = input.emailSteps.length;
    const taskCount = input.taskSteps?.length ?? 0;

    // ── Run all analyses ──────────────────────────────────────────────────
    const spamAnalysis = analyzeSpamScore(input.emailSteps);
    const personalization = analyzePersonalization(input.emailSteps);
    const cadenceFlags = analyzeCadenceBestPractices(input, sortedDelays);
    const sendWindowFlags = analyzeSendWindows(input);
    const enrollmentFlags = analyzeEnrollment(input);
    const orderingFlags = validateStepOrdering(emailDelays);
    const compliance = analyzeCompliance(input);
    const timeline = buildTimeline(input.emailSteps, input.taskSteps);

    // Merge ordering flags into cadence flags
    const allCadenceFlags = [...cadenceFlags, ...orderingFlags];

    // ── Compute estimated completion days if enrollment volume known ─────
    const dailyLimit = input.settings?.dailySendLimit ?? 50;
    const estimatedVolume = input.enrollmentCriteria?.estimatedListSize;
    const estimatedCompletionDays = estimatedVolume
      ? Math.ceil(estimatedVolume / dailyLimit) + maxDelay
      : undefined;

    // ── Build deliverability report ─────────────────────────────────────
    const deliverability: z.infer<typeof DeliverabilityReportSchema> = {
      overallScore: spamAnalysis.score,
      subjectLineFlags: spamAnalysis.subjectFlags,
      bodyFlags: spamAnalysis.bodyFlags,
      personalizationFlags: personalization.flags,
      cadenceFlags: allCadenceFlags,
      enrollmentFlags,
      sendWindowFlags,
    };

    // ── Dry run: return analysis only ─────────────────────────────────────
    if (input.dryRun) {
      return this.success(
        {
          sequenceId: 'dry-run',
          name: input.name,
          status: 'preview',
          dryRun: true,
          totalSteps: emailCount + taskCount,
          emailSteps: emailCount,
          taskSteps: taskCount,
          estimatedDuration: `${maxDelay} days (~${durationWeeks} week${durationWeeks !== 1 ? 's' : ''})`,
          estimatedCompletionDays,
          timeline,
          compliance,
          deliverability,
          portalUrl: `https://app.hubspot.com/sequences/${portalId}`,
        },
        start,
        reqs,
      );
    }

    // ── Hard compliance gates (block creation if critical issues) ────────
    if (!compliance.canSpam.unsubscribeLinkPresent) {
      return this.fail(
        'COMPLIANCE_VIOLATION',
        'Cannot create cadence: unsubscribe link is disabled. CAN-SPAM requires an opt-out mechanism in every commercial email. Set settings.unsubscribeLink=true.',
        false,
        start,
        reqs,
      );
    }

    // ── Build combined steps for HubSpot API ────────────────────────────
    try {
      const allSteps: Array<Record<string, unknown>> = [];

      const emailStepsSorted = input.emailSteps
        .map((s, i) => ({ ...s, stepType: 'email' as const, originalIndex: i }));
      const taskStepsSorted = (input.taskSteps ?? [])
        .map((s, i) => ({ ...s, stepType: 'task' as const, originalIndex: i }));
      const combined = [...emailStepsSorted, ...taskStepsSorted]
        .sort((a, b) => a.delayDays - b.delayDays);

      for (const step of combined) {
        if (step.stepType === 'email') {
          const emailStep = step as (typeof emailStepsSorted)[0];
          const stepDef: Record<string, unknown> = {
            type: 'EMAIL',
            delay: { days: emailStep.delayDays },
            subject: emailStep.subject,
            body: emailStep.body,
          };
          if (emailStep.sendWindow) {
            stepDef.sendWindow = emailStep.sendWindow;
          }
          if (emailStep.abVariant) {
            stepDef.abTest = {
              variant: {
                subject: emailStep.abVariant.subject,
                body: emailStep.abVariant.body,
              },
              splitPercentage: emailStep.abVariant.splitPercentage,
            };
          }
          allSteps.push(stepDef);
        } else {
          const taskStep = step as (typeof taskStepsSorted)[0];
          allSteps.push({
            type: 'TASK',
            delay: { days: taskStep.delayDays },
            taskType: taskStep.type,
            title: taskStep.title,
            notes: taskStep.notes || '',
            priority: taskStep.priority,
          });
        }
      }

      // ── Create sequence via HubSpot API ─────────────────────────────────
      reqs++;
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/automation/v3/sequences',
          body: {
            name: input.name,
            description: input.description || '',
            steps: allSteps,
            settings: {
              sendFromOwner: input.settings?.sendFromOwner ?? true,
              includeUnsubscribeLink: input.settings?.unsubscribeLink ?? true,
              onReply: input.settings?.replyHandling || 'stop_sequence',
              onBounce: input.settings?.bounceHandling || 'stop_sequence',
              onMeetingBooked: input.settings?.meetingBookedAction || 'stop_sequence',
              dailySendLimit: input.settings?.dailySendLimit || 50,
              throttlePerHour: input.settings?.throttlePerHour || 20,
            },
          },
        }),
      );

      const data = (await (result as Response).json()) as {
        id: string;
        name: string;
        status: string;
      };

      // ── Set up auto-enrollment if specified ─────────────────────────────
      if (input.enrollmentCriteria?.listIds?.length) {
        reqs++;
        try {
          await ctx.rateLimiter.add(() =>
            ctx.hubspotClient.apiRequest({
              method: 'POST',
              path: `/automation/v3/sequences/${data.id}/enrollment`,
              body: {
                listIds: input.enrollmentCriteria!.listIds,
                filters: input.enrollmentCriteria!.filters || [],
              },
            }),
          );
        } catch {
          // Enrollment setup is non-critical — the sequence still works with manual enrollment.
          // The deliverability report already surfaced any enrollment volume concerns.
        }
      }

      // ── Audit log ─────────────────────────────────────────────────────────
      await ctx.auditLogger.log({
        user: ctx.user,
        action: 'cold_email_cadence',
        target: `sequence:${data.id}`,
        input: {
          name: input.name,
          emailSteps: emailCount,
          taskSteps: taskCount,
          deliverabilityScore: spamAnalysis.score,
          compliancePass: compliance.canSpam.pass && compliance.gdpr.pass,
        },
        result: 'success',
      });

      return this.success(
        {
          sequenceId: data.id,
          name: data.name || input.name,
          status: data.status || 'draft',
          dryRun: false,
          totalSteps: emailCount + taskCount,
          emailSteps: emailCount,
          taskSteps: taskCount,
          estimatedDuration: `${maxDelay} days (~${durationWeeks} week${durationWeeks !== 1 ? 's' : ''})`,
          estimatedCompletionDays,
          timeline,
          compliance,
          deliverability,
          portalUrl: `https://app.hubspot.com/sequences/${portalId}/sequence/${data.id}`,
        },
        start,
        reqs,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail(
        'HUBSPOT_API_ERROR',
        msg,
        msg.includes('429'),
        start,
        reqs,
      );
    }
  }
}

export default new ColdEmailCadenceSkill();
