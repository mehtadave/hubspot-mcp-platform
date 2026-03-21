import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { validator } from '../validation.js';

// ─── Constants ──────────────────────────────────────────────────────────────

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const TOKEN_RE = /\{\{\s*([\w.]+)\s*\}\}/g;
const IMG_TAG_RE = /<img\b[^>]*>/gi;
const FONT_SIZE_RE = /font-size:\s*(\d+(?:\.\d+)?)(px|pt|em|rem)/gi;
const LINK_TEXT_RE = /<a\b[^>]*>(.*?)<\/a>/gi;
const MEDIA_QUERY_RE = /@media\b/i;
const VIEWPORT_META_RE = /<meta\b[^>]*name\s*=\s*["']viewport["'][^>]*>/i;
const FLEXBOX_RE = /display\s*:\s*flex/i;
const GRID_RE = /display\s*:\s*grid/i;
const BG_IMAGE_RE = /background(-image)?\s*:\s*url\(/i;
const FORM_ELEMENT_RE = /<(form|input|select|textarea|button)\b/gi;
const SCRIPT_RE = /<script\b/gi;
const MAX_WIDTH_100_RE = /max-width\s*:\s*100%/;

const WEB_SAFE_FONTS = new Set([
  'arial', 'helvetica', 'times new roman', 'times', 'courier new', 'courier',
  'georgia', 'palatino', 'garamond', 'verdana', 'tahoma', 'trebuchet ms',
  'impact', 'comic sans ms', 'lucida console', 'lucida sans unicode',
]);

const CATEGORY_IDS: Record<string, number> = {
  sales_outreach: 1, follow_up: 2, meeting_request: 3, proposal: 4,
  newsletter: 5, product_announcement: 6, event_invitation: 7, onboarding: 8,
  re_engagement: 9, feedback_request: 10, referral_request: 11, custom: 0,
};

// Categories that should be concise / personal in tone
const SHORT_FORM_CATEGORIES = new Set(['sales_outreach', 'follow_up', 'meeting_request', 'referral_request']);
// Categories that benefit from structured multi-section layout
const STRUCTURED_CATEGORIES = new Set(['newsletter', 'product_announcement', 'event_invitation']);

type Severity = 'error' | 'warning' | 'info';

interface DiagnosticEntry {
  severity: Severity;
  category: string;
  message: string;
}

// ─── Input / Output Schemas ─────────────────────────────────────────────────

const DesignSchema = z.object({
  templateType: z.enum(['drag_and_drop', 'coded', 'plain_text']).default('drag_and_drop'),
  headerImage: z.string().url().optional().describe('Header image URL'),
  logoUrl: z.string().url().optional().describe('Company logo URL'),
  primaryColor: z.string().optional().describe('Primary brand color (hex, e.g. #0091ae)'),
  secondaryColor: z.string().optional().describe('Secondary brand color (hex)'),
  fontFamily: z.string().optional().describe('Font family'),
  layout: z.enum(['single_column', 'two_column', 'sidebar_left', 'sidebar_right', 'hero_header'])
    .default('single_column'),
  ctaButton: z.object({
    text: z.string().min(1),
    url: z.string().url(),
    color: z.string().optional(),
  }).optional().describe('Call-to-action button'),
  socialLinks: z.array(z.object({
    platform: z.enum(['linkedin', 'twitter', 'facebook', 'instagram', 'youtube']),
    url: z.string().url(),
  })).optional(),
  footer: z.object({
    companyName: z.string().optional(),
    address: z.string().optional(),
    unsubscribeText: z.string().optional(),
  }).optional(),
}).optional().describe('Visual design configuration');

const PersonalizationTokenSchema = z.object({
  token: z.string().describe('Token name (e.g. "contact.firstname")'),
  fallback: z.string().describe('Default value if token is empty'),
});

const Input = z.object({
  name: z.string().min(1).max(200).describe('Template name'),
  subject: z.string().min(1).max(200).describe('Default subject line (supports personalization tokens like {{contact.firstname}})'),
  category: z.enum([
    'sales_outreach', 'follow_up', 'meeting_request', 'proposal',
    'newsletter', 'product_announcement', 'event_invitation', 'onboarding',
    're_engagement', 'feedback_request', 'referral_request', 'custom',
  ]).describe('Template category'),
  body: z.string().min(1).describe('Email body content (HTML supported, use HubSpot personalization tokens)'),
  plainTextBody: z.string().optional().describe('Plain-text fallback body. Strongly recommended for accessibility and deliverability.'),
  design: DesignSchema,
  personalizationTokens: z.array(PersonalizationTokenSchema).optional()
    .describe('Personalization tokens with fallback values'),
  folder: z.string().optional().describe('Template folder name'),
  usageContext: z.enum(['marketing_email', 'sales_email', 'both']).default('both'),
  dryRun: z.boolean().default(false).describe('Preview template, run all checks, but do not create in HubSpot'),
});
type In = z.infer<typeof Input>;

const DiagnosticSchema = z.object({
  severity: z.enum(['error', 'warning', 'info']),
  category: z.string(),
  message: z.string(),
});

const Output = z.object({
  templateId: z.string(),
  name: z.string(),
  status: z.string(),
  previewUrl: z.string(),
  portalUrl: z.string(),
  tokenCount: z.number(),
  renderedHtml: z.string().optional().describe('Full rendered HTML (included in dryRun mode)'),
  complianceReport: z.object({
    canSpamPassed: z.boolean(),
    hasUnsubscribeLink: z.boolean(),
    hasPhysicalAddress: z.boolean(),
    hasHonestSenderIdentity: z.boolean(),
  }).optional(),
  accessibilityScore: z.number().optional().describe('0-100 accessibility score'),
  renderingCompatibility: z.object({
    outlookSafe: z.boolean(),
    issues: z.array(DiagnosticSchema),
  }).optional(),
  diagnostics: z.array(DiagnosticSchema).optional(),
});
type Out = z.infer<typeof Output>;

// ─── Skill Implementation ───────────────────────────────────────────────────

class EmailTemplateCreatorSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'email_template_creator',
    description:
      'Create production-grade email templates in HubSpot with full CAN-SPAM compliance, ' +
      'email-client compatibility analysis, accessibility scoring, responsive design validation, ' +
      'and personalization token verification. Supports dryRun mode for preview-only runs.',
    hub: 'marketing',
    requiredScopes: ['content'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  // ── Main Execute ────────────────────────────────────────────────────────

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let reqs = 0;
    const portalId = process.env.HUBSPOT_PORTAL_ID || 'unknown';
    const diagnostics: DiagnosticEntry[] = [];

    try {
      // ── Pre-flight: duplicate name check ──────────────────────────────
      if (!input.dryRun) {
        reqs++;
        const duplicateCheck = await this.checkDuplicateName(input.name, input.usageContext, ctx);
        if (duplicateCheck) {
          return this.fail('DUPLICATE_TEMPLATE_NAME', duplicateCheck, false, start, reqs);
        }
      }

      // ── Pre-flight: folder existence ──────────────────────────────────
      if (input.folder && !input.dryRun) {
        reqs++;
        const folderExists = await this.checkFolderExists(input.folder, ctx);
        if (!folderExists) {
          diagnostics.push({
            severity: 'warning',
            category: 'preflight',
            message: `Folder "${input.folder}" was not found. HubSpot will create it automatically, but verify the name is intentional.`,
          });
        }
      }

      // ── Pre-flight: personalization token validation ──────────────────
      if (input.personalizationTokens?.length) {
        reqs++;
        const tokenDiags = await this.validatePersonalizationTokens(input.personalizationTokens, ctx);
        diagnostics.push(...tokenDiags);
      }

      // Warn on subject-line tokens without fallbacks
      const subjectTokens = this.extractTokenNames(input.subject);
      if (subjectTokens.length > 0) {
        const declaredTokenMap = new Map(
          (input.personalizationTokens || []).map((t) => [t.token, t.fallback]),
        );
        for (const tok of subjectTokens) {
          const fb = declaredTokenMap.get(tok);
          if (!fb) {
            diagnostics.push({
              severity: 'error',
              category: 'personalization',
              message: `Subject line contains token "{{${tok}}}" without a declared fallback. Empty subject lines harm deliverability.`,
            });
          }
        }
      }

      // ── Build HTML ────────────────────────────────────────────────────
      const rawHtml = input.design?.templateType === 'plain_text'
        ? input.body
        : this.buildEmailHtml(input);

      // Apply personalization token fallbacks
      const processedHtml = this.applyTokenFallbacks(rawHtml, input.personalizationTokens || []);

      // ── CAN-SPAM compliance ───────────────────────────────────────────
      const compliance = this.checkCanSpamCompliance(processedHtml, input);
      if (!compliance.canSpamPassed) {
        for (const issue of this.complianceIssues(compliance)) {
          diagnostics.push({ severity: 'error', category: 'can-spam', message: issue });
        }
        if (!input.dryRun) {
          return this.fail(
            'CAN_SPAM_VIOLATION',
            `Template fails CAN-SPAM compliance: ${this.complianceIssues(compliance).join('; ')}`,
            false,
            start,
            reqs,
          );
        }
      }

      // ── Email client compatibility ────────────────────────────────────
      const renderingIssues = this.checkEmailClientCompatibility(processedHtml);
      diagnostics.push(...renderingIssues);

      // ── Accessibility checks ──────────────────────────────────────────
      const a11yDiags = this.checkAccessibility(processedHtml, input);
      diagnostics.push(...a11yDiags);
      const accessibilityScore = this.computeAccessibilityScore(a11yDiags);

      // ── Responsive design validation ──────────────────────────────────
      const responsiveDiags = this.checkResponsiveDesign(processedHtml);
      diagnostics.push(...responsiveDiags);

      // ── Brand consistency ─────────────────────────────────────────────
      const brandDiags = this.checkBrandConsistency(input);
      diagnostics.push(...brandDiags);

      // ── Category best practices ───────────────────────────────────────
      const categoryDiags = this.checkCategoryBestPractices(input);
      diagnostics.push(...categoryDiags);

      // ── Abort on blocking errors (non-dryRun) ────────────────────────
      const blockingErrors = diagnostics.filter((d) => d.severity === 'error');
      if (blockingErrors.length > 0 && !input.dryRun) {
        return this.fail(
          'PREFLIGHT_ERRORS',
          `Template has ${blockingErrors.length} blocking error(s): ${blockingErrors.map((e) => e.message).join('; ')}`,
          false,
          start,
          reqs,
        );
      }

      // ── Dry-run: return analysis without creating ─────────────────────
      if (input.dryRun) {
        return this.success(
          {
            templateId: 'dry-run',
            name: input.name,
            status: 'preview',
            previewUrl: '',
            portalUrl: '',
            tokenCount: input.personalizationTokens?.length || 0,
            renderedHtml: processedHtml,
            complianceReport: compliance,
            accessibilityScore,
            renderingCompatibility: {
              outlookSafe: renderingIssues.filter((d) => d.category === 'outlook').length === 0,
              issues: renderingIssues,
            },
            diagnostics,
          },
          start,
          reqs,
        );
      }

      // ── Create template via HubSpot API ───────────────────────────────
      if (input.usageContext === 'sales_email') {
        return await this.createSalesTemplate(input, processedHtml, portalId, compliance, accessibilityScore, renderingIssues, diagnostics, ctx, start, reqs);
      }
      return await this.createMarketingTemplate(input, processedHtml, portalId, compliance, accessibilityScore, renderingIssues, diagnostics, ctx, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, reqs);
    }
  }

  // ── Pre-flight Helpers ──────────────────────────────────────────────────

  private async checkDuplicateName(
    name: string,
    usageContext: string,
    ctx: SkillContext,
  ): Promise<string | null> {
    try {
      const path = usageContext === 'sales_email'
        ? '/email/v1/templates'
        : '/marketing/v3/emails/templates';
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path, qs: { name, limit: 1 } }),
      );
      const data = await (result as Response).json() as { total?: number; results?: unknown[] };
      const count = data.total ?? data.results?.length ?? 0;
      if (count > 0) {
        return `A template named "${name}" already exists. Choose a unique name to avoid confusion.`;
      }
    } catch {
      // Non-fatal: if the search fails we proceed optimistically
    }
    return null;
  }

  private async checkFolderExists(folder: string, ctx: SkillContext): Promise<boolean> {
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'GET',
          path: '/filemanager/api/v3/folders',
          qs: { name: folder, limit: 1 },
        }),
      );
      const data = await (result as Response).json() as { total?: number; results?: unknown[] };
      return (data.total ?? data.results?.length ?? 0) > 0;
    } catch {
      return false;
    }
  }

  private async validatePersonalizationTokens(
    tokens: { token: string; fallback: string }[],
    ctx: SkillContext,
  ): Promise<DiagnosticEntry[]> {
    const diags: DiagnosticEntry[] = [];

    // Group tokens by object type (e.g. "contact.firstname" -> objectType "contact")
    const byObject = new Map<string, string[]>();
    for (const t of tokens) {
      const parts = t.token.split('.');
      if (parts.length < 2) {
        diags.push({
          severity: 'error',
          category: 'personalization',
          message: `Token "${t.token}" is not in the expected "objectType.property" format.`,
        });
        continue;
      }
      const objType = parts[0];
      const propName = parts.slice(1).join('.');
      if (!byObject.has(objType)) byObject.set(objType, []);
      byObject.get(objType)!.push(propName);

      if (!t.fallback || t.fallback.trim().length === 0) {
        diags.push({
          severity: 'warning',
          category: 'personalization',
          message: `Token "${t.token}" has an empty fallback value. Recipients with missing data will see blank content.`,
        });
      }
    }

    // Validate each group against HubSpot properties
    for (const [objectType, propNames] of byObject) {
      try {
        const propsRecord: Record<string, string> = {};
        for (const p of propNames) propsRecord[p] = 'test';
        const result = await validator.validateProperties(objectType, propsRecord, ctx.hubspotClient);
        if (!result.valid) {
          for (const err of result.errors) {
            diags.push({ severity: 'warning', category: 'personalization', message: err });
          }
        }
      } catch {
        diags.push({
          severity: 'info',
          category: 'personalization',
          message: `Could not validate properties for object type "${objectType}". Verify tokens manually.`,
        });
      }
    }

    return diags;
  }

  // ── CAN-SPAM Compliance ─────────────────────────────────────────────────

  private checkCanSpamCompliance(
    html: string,
    input: In,
  ): { canSpamPassed: boolean; hasUnsubscribeLink: boolean; hasPhysicalAddress: boolean; hasHonestSenderIdentity: boolean } {
    const lowerHtml = html.toLowerCase();

    const hasUnsubscribeLink =
      lowerHtml.includes('unsubscribe_link') ||
      lowerHtml.includes('unsubscribe') && (lowerHtml.includes('href') || lowerHtml.includes('{{'));

    const hasPhysicalAddress = !!(
      input.design?.footer?.address &&
      input.design.footer.address.trim().length > 10
    );

    const hasHonestSenderIdentity = !!(
      input.design?.footer?.companyName &&
      input.design.footer.companyName.trim().length > 0
    );

    return {
      canSpamPassed: hasUnsubscribeLink && hasPhysicalAddress && hasHonestSenderIdentity,
      hasUnsubscribeLink,
      hasPhysicalAddress,
      hasHonestSenderIdentity,
    };
  }

  private complianceIssues(
    c: { hasUnsubscribeLink: boolean; hasPhysicalAddress: boolean; hasHonestSenderIdentity: boolean },
  ): string[] {
    const issues: string[] = [];
    if (!c.hasUnsubscribeLink) issues.push('Missing unsubscribe link (CAN-SPAM requires a clear opt-out mechanism)');
    if (!c.hasPhysicalAddress) issues.push('Missing physical mailing address in footer (CAN-SPAM requirement)');
    if (!c.hasHonestSenderIdentity) issues.push('Missing company name / sender identity in footer (CAN-SPAM requirement)');
    return issues;
  }

  // ── Email Client Compatibility ──────────────────────────────────────────

  private checkEmailClientCompatibility(html: string): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];

    if (FLEXBOX_RE.test(html)) {
      diags.push({
        severity: 'warning',
        category: 'outlook',
        message: 'CSS flexbox detected. Outlook (Windows) does not support flexbox; use table-based layouts instead.',
      });
    }

    if (GRID_RE.test(html)) {
      diags.push({
        severity: 'warning',
        category: 'outlook',
        message: 'CSS grid detected. Outlook (Windows) does not support CSS grid; use table-based layouts instead.',
      });
    }

    if (BG_IMAGE_RE.test(html)) {
      diags.push({
        severity: 'warning',
        category: 'outlook',
        message: 'CSS background-image detected. Outlook (Windows) strips background images; use <img> tags with VML fallbacks.',
      });
    }

    if (SCRIPT_RE.test(html)) {
      diags.push({
        severity: 'error',
        category: 'rendering',
        message: 'JavaScript (<script>) detected. All major email clients strip JavaScript. Remove it.',
      });
    }

    if (FORM_ELEMENT_RE.test(html)) {
      diags.push({
        severity: 'warning',
        category: 'rendering',
        message: 'HTML form elements detected. Most email clients do not support forms; link to a hosted form page instead.',
      });
    }

    // Image checks
    let match: RegExpExecArray | null;
    IMG_TAG_RE.lastIndex = 0;
    while ((match = IMG_TAG_RE.exec(html)) !== null) {
      const tag = match[0];
      if (!/alt\s*=/i.test(tag)) {
        diags.push({
          severity: 'warning',
          category: 'rendering',
          message: `<img> tag missing alt attribute: ${tag.substring(0, 80)}...`,
        });
      }
      if (!/width\s*=/i.test(tag)) {
        diags.push({
          severity: 'warning',
          category: 'rendering',
          message: `<img> tag missing width attribute (may cause layout shift in Outlook): ${tag.substring(0, 80)}...`,
        });
      }
      if (!/height\s*=/i.test(tag)) {
        diags.push({
          severity: 'info',
          category: 'rendering',
          message: `<img> tag missing height attribute: ${tag.substring(0, 80)}...`,
        });
      }
    }

    return diags;
  }

  // ── Accessibility ───────────────────────────────────────────────────────

  private checkAccessibility(html: string, input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];

    // Alt text on images
    IMG_TAG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = IMG_TAG_RE.exec(html)) !== null) {
      const tag = match[0];
      if (!/alt\s*=/i.test(tag)) {
        diags.push({ severity: 'warning', category: 'accessibility', message: 'Image missing alt text for screen readers.' });
      } else if (/alt\s*=\s*["']\s*["']/i.test(tag)) {
        // empty alt attribute — acceptable for decorative images, but flag it
        diags.push({ severity: 'info', category: 'accessibility', message: 'Image has empty alt text. Acceptable for decorative images only.' });
      }
    }

    // Font size check
    FONT_SIZE_RE.lastIndex = 0;
    while ((match = FONT_SIZE_RE.exec(html)) !== null) {
      const size = parseFloat(match[1]);
      const unit = match[2];
      let pxSize = size;
      if (unit === 'pt') pxSize = size * (4 / 3);
      if (unit === 'em' || unit === 'rem') pxSize = size * 16;
      if (pxSize < 14) {
        diags.push({
          severity: 'warning',
          category: 'accessibility',
          message: `Font size ${match[0]} (${Math.round(pxSize)}px equivalent) is below 14px minimum for email readability.`,
        });
      }
    }

    // Link text quality
    LINK_TEXT_RE.lastIndex = 0;
    while ((match = LINK_TEXT_RE.exec(html)) !== null) {
      const linkText = match[1].replace(/<[^>]*>/g, '').trim().toLowerCase();
      if (['click here', 'here', 'read more', 'learn more', 'link'].includes(linkText)) {
        diags.push({
          severity: 'warning',
          category: 'accessibility',
          message: `Link text "${linkText}" is not descriptive. Use text that describes the destination (e.g., "View pricing plans").`,
        });
      }
    }

    // Plain-text fallback
    if (!input.plainTextBody && input.design?.templateType !== 'plain_text') {
      diags.push({
        severity: 'warning',
        category: 'accessibility',
        message: 'No plain-text fallback provided. Screen readers and text-only clients need a plain-text version.',
      });
    }

    return diags;
  }

  private computeAccessibilityScore(diags: DiagnosticEntry[]): number {
    const a11yDiags = diags.filter((d) => d.category === 'accessibility');
    let score = 100;
    for (const d of a11yDiags) {
      if (d.severity === 'error') score -= 20;
      else if (d.severity === 'warning') score -= 10;
      else score -= 3;
    }
    return Math.max(0, Math.min(100, score));
  }

  // ── Responsive Design ───────────────────────────────────────────────────

  private checkResponsiveDesign(html: string): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];

    if (!VIEWPORT_META_RE.test(html)) {
      diags.push({
        severity: 'warning',
        category: 'responsive',
        message: 'Missing viewport meta tag. Mobile devices may not scale the email correctly.',
      });
    }

    if (!MEDIA_QUERY_RE.test(html)) {
      diags.push({
        severity: 'warning',
        category: 'responsive',
        message: 'No CSS media queries found. Consider adding responsive breakpoints for mobile.',
      });
    }

    // Images without max-width: 100%
    IMG_TAG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = IMG_TAG_RE.exec(html)) !== null) {
      const tag = match[0];
      if (!MAX_WIDTH_100_RE.test(tag)) {
        diags.push({
          severity: 'info',
          category: 'responsive',
          message: 'Image without max-width:100% may overflow on mobile screens.',
        });
        break; // only report once
      }
    }

    // Table layouts without mobile consideration
    if (/<table\b/i.test(html) && !MEDIA_QUERY_RE.test(html)) {
      diags.push({
        severity: 'warning',
        category: 'responsive',
        message: 'Table-based layout detected without media queries. Tables may not reflow on small screens.',
      });
    }

    return diags;
  }

  // ── Brand Consistency ───────────────────────────────────────────────────

  private checkBrandConsistency(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];
    const design = input.design;
    if (!design) return diags;

    // Hex color validation
    for (const [label, color] of [
      ['primaryColor', design.primaryColor],
      ['secondaryColor', design.secondaryColor],
      ['ctaButton.color', design.ctaButton?.color],
    ] as const) {
      if (color && !HEX_COLOR_RE.test(color)) {
        diags.push({
          severity: 'warning',
          category: 'brand',
          message: `${label} value "${color}" is not a valid hex color (expected #RGB or #RRGGBB).`,
        });
      }
    }

    // Font family web-safe check
    if (design.fontFamily) {
      const families = design.fontFamily.split(',').map((f) => f.trim().replace(/['"]/g, '').toLowerCase());
      const hasWebSafe = families.some((f) => WEB_SAFE_FONTS.has(f));
      if (!hasWebSafe) {
        diags.push({
          severity: 'warning',
          category: 'brand',
          message: `Font "${design.fontFamily}" does not include a web-safe fallback. Email clients that lack custom font support will use a default serif/sans-serif.`,
        });
      }
    }

    // CTA hover state note
    if (design.ctaButton) {
      diags.push({
        severity: 'info',
        category: 'brand',
        message: 'CTA button has no hover-state styling. Consider adding a :hover color in a <style> block for clients that support it.',
      });
    }

    return diags;
  }

  // ── Category Best Practices ─────────────────────────────────────────────

  private checkCategoryBestPractices(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];
    const bodyLength = input.body.replace(/<[^>]*>/g, '').trim().length;

    if (SHORT_FORM_CATEGORIES.has(input.category)) {
      if (bodyLength > 1500) {
        diags.push({
          severity: 'warning',
          category: 'best-practice',
          message: `Category "${input.category}" works best as a short, personal email. Body text (~${bodyLength} chars) may be too long; aim for under 1,000 characters.`,
        });
      }
      if (input.design?.layout === 'two_column' || input.design?.layout === 'sidebar_left' || input.design?.layout === 'sidebar_right') {
        diags.push({
          severity: 'info',
          category: 'best-practice',
          message: `Multi-column layouts are unusual for "${input.category}" emails. A single-column layout feels more personal.`,
        });
      }
    }

    if (STRUCTURED_CATEGORIES.has(input.category)) {
      // Expect some structure: headings, multiple sections
      const headingCount = (input.body.match(/<h[1-6]\b/gi) || []).length;
      if (headingCount < 2 && bodyLength > 500) {
        diags.push({
          severity: 'info',
          category: 'best-practice',
          message: `"${input.category}" emails benefit from multiple sections with headings. Consider breaking the content into titled sections.`,
        });
      }
    }

    if (input.category === 'onboarding' && !input.design?.ctaButton) {
      diags.push({
        severity: 'info',
        category: 'best-practice',
        message: 'Onboarding emails typically include a clear CTA button (e.g., "Get Started"). Consider adding one.',
      });
    }

    return diags;
  }

  // ── Token Helpers ───────────────────────────────────────────────────────

  private extractTokenNames(text: string): string[] {
    const names: string[] = [];
    TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN_RE.exec(text)) !== null) {
      names.push(match[1]);
    }
    return names;
  }

  private applyTokenFallbacks(html: string, tokens: { token: string; fallback: string }[]): string {
    let processed = html;
    for (const token of tokens) {
      const hubspotToken = `{% if ${token.token} %}{{ ${token.token} }}{% else %}${token.fallback}{% endif %}`;
      const escaped = token.token.replace(/\./g, '\\.');
      processed = processed.replace(
        new RegExp(`\\{\\{\\s*${escaped}\\s*\\}\\}`, 'g'),
        hubspotToken,
      );
    }
    return processed;
  }

  // ── HTML Builder ────────────────────────────────────────────────────────

  private buildEmailHtml(input: In): string {
    const design = input.design || {};
    const primaryColor = design.primaryColor || '#0091ae';
    const fontFamily = design.fontFamily || 'Arial, Helvetica, sans-serif';
    const maxWidth = '600px';

    const parts: string[] = [];

    parts.push(`<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<title>${this.escapeHtml(input.name)}</title>
<!--[if mso]>
<noscript>
<xml>
<o:OfficeDocumentSettings>
<o:AllowPNG/>
<o:PixelsPerInch>96</o:PixelsPerInch>
</o:OfficeDocumentSettings>
</xml>
</noscript>
<![endif]-->
<style>
  /* Reset */
  body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
  table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
  img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
  body { margin: 0; padding: 0; width: 100% !important; height: 100% !important; font-family: ${fontFamily}; background-color: #f5f8fa; }

  /* Container */
  .email-container { max-width: ${maxWidth}; margin: 0 auto; }

  /* Sections */
  .header { padding: 20px; text-align: center; }
  .content { padding: 30px 40px; line-height: 1.6; font-size: 16px; color: #33475b; }
  .footer { padding: 20px 40px; background: #f5f8fa; font-size: 12px; color: #7c98b6; text-align: center; line-height: 1.5; }

  /* CTA */
  .cta-btn {
    display: inline-block; padding: 14px 28px; background: ${primaryColor}; color: #ffffff !important;
    text-decoration: none; border-radius: 4px; font-weight: bold; font-size: 16px;
    mso-padding-alt: 14px 28px;
  }
  .cta-btn:hover { opacity: 0.9; }

  a { color: ${primaryColor}; }

  /* Responsive */
  @media only screen and (max-width: 620px) {
    .email-container { width: 100% !important; }
    .content { padding: 20px !important; }
    .footer { padding: 15px 20px !important; }
    .stack-column { display: block !important; width: 100% !important; }
    img { max-width: 100% !important; height: auto !important; }
  }
</style>
</head>
<body style="margin:0; padding:0; background-color:#f5f8fa;">
<center>
<!--[if mso]><table role="presentation" cellspacing="0" cellpadding="0" border="0" width="${parseInt(maxWidth)}" align="center"><tr><td><![endif]-->
<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" class="email-container" style="max-width:${maxWidth}; margin:0 auto; background:#ffffff;">`);

    // Header
    if (design.logoUrl || design.headerImage) {
      parts.push(`
<tr><td class="header" style="padding:20px; text-align:center;">`);
      if (design.logoUrl) {
        parts.push(`<img src="${this.escapeAttr(design.logoUrl)}" alt="${this.escapeAttr(input.design?.footer?.companyName || 'Company')} logo" width="150" style="max-height:50px; width:auto;" />`);
      }
      if (design.headerImage) {
        parts.push(`<img src="${this.escapeAttr(design.headerImage)}" alt="Email header" width="${parseInt(maxWidth)}" style="width:100%; max-width:${maxWidth}; height:auto; display:block;" />`);
      }
      parts.push(`</td></tr>`);
    }

    // Content
    parts.push(`
<tr><td class="content" style="padding:30px 40px; line-height:1.6; font-size:16px; color:#33475b;">
${input.body}`);

    // CTA Button
    if (design.ctaButton) {
      const btnColor = design.ctaButton.color || primaryColor;
      parts.push(`
<div style="text-align:center; margin:30px 0;">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${this.escapeAttr(design.ctaButton.url)}" style="height:48px;v-text-anchor:middle;width:200px;" arcsize="8%" strokecolor="${btnColor}" fillcolor="${btnColor}"><w:anchorlock/><center style="color:#ffffff;font-family:${fontFamily};font-size:16px;font-weight:bold;">${this.escapeHtml(design.ctaButton.text)}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${this.escapeAttr(design.ctaButton.url)}" class="cta-btn" style="background:${btnColor}; display:inline-block; padding:14px 28px; color:#ffffff; text-decoration:none; border-radius:4px; font-weight:bold; font-size:16px;">${this.escapeHtml(design.ctaButton.text)}</a><!--<![endif]-->
</div>`);
    }

    parts.push(`
</td></tr>`);

    // Footer
    parts.push(`
<tr><td class="footer" style="padding:20px 40px; background:#f5f8fa; font-size:12px; color:#7c98b6; text-align:center; line-height:1.5;">`);

    if (design.socialLinks?.length) {
      parts.push(`<div style="margin-bottom:15px;">`);
      for (const link of design.socialLinks) {
        parts.push(`<a href="${this.escapeAttr(link.url)}" style="margin:0 8px; color:${primaryColor}; text-decoration:none;">${this.escapeHtml(link.platform)}</a>`);
      }
      parts.push(`</div>`);
    }

    if (design.footer?.companyName) {
      parts.push(`<p style="margin:5px 0;">${this.escapeHtml(design.footer.companyName)}</p>`);
    }
    if (design.footer?.address) {
      parts.push(`<p style="margin:5px 0;">${this.escapeHtml(design.footer.address)}</p>`);
    }
    parts.push(`<p style="margin:10px 0;">${design.footer?.unsubscribeText || '<a href="{{ unsubscribe_link }}" style="color:#7c98b6;">Unsubscribe</a>'}</p>`);
    parts.push(`</td></tr>`);

    parts.push(`
</table>
<!--[if mso]></td></tr></table><![endif]-->
</center>
</body>
</html>`);

    return parts.join('');
  }

  // ── API Creation Methods ────────────────────────────────────────────────

  private async createSalesTemplate(
    input: In,
    html: string,
    portalId: string,
    compliance: Out['complianceReport'],
    accessibilityScore: number,
    renderingIssues: DiagnosticEntry[],
    diagnostics: DiagnosticEntry[],
    ctx: SkillContext,
    start: number,
    reqs: number,
  ): Promise<SkillResult<Out>> {
    reqs++;
    const result = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.apiRequest({
        method: 'POST',
        path: '/email/v1/templates',
        body: {
          name: input.name,
          subject: input.subject,
          body: html,
          folderId: input.folder,
        },
      }),
    );
    const data = await (result as Response).json() as { id: string; name: string };

    await ctx.auditLogger.log({
      user: ctx.user,
      action: 'email_template_creator',
      target: `template:${data.id}`,
      input: { name: input.name, category: input.category, tokenCount: input.personalizationTokens?.length || 0 },
      result: 'success',
    });

    return this.success(
      {
        templateId: data.id,
        name: data.name || input.name,
        status: 'created',
        previewUrl: `https://app.hubspot.com/sales-templates/${portalId}/template/${data.id}`,
        portalUrl: `https://app.hubspot.com/sales-templates/${portalId}/template/${data.id}`,
        tokenCount: input.personalizationTokens?.length || 0,
        complianceReport: compliance!,
        accessibilityScore,
        renderingCompatibility: {
          outlookSafe: renderingIssues.filter((d) => d.category === 'outlook').length === 0,
          issues: renderingIssues,
        },
        diagnostics,
      },
      start,
      reqs,
    );
  }

  private async createMarketingTemplate(
    input: In,
    html: string,
    portalId: string,
    compliance: Out['complianceReport'],
    accessibilityScore: number,
    renderingIssues: DiagnosticEntry[],
    diagnostics: DiagnosticEntry[],
    ctx: SkillContext,
    start: number,
    reqs: number,
  ): Promise<SkillResult<Out>> {
    reqs++;
    const templateBody: Record<string, unknown> = {
      name: input.name,
      subject: input.subject,
      source: html,
      folder: input.folder || 'Generated Templates',
      categoryId: CATEGORY_IDS[input.category] ?? 0,
    };

    const result = await ctx.rateLimiter.add(() =>
      ctx.hubspotClient.apiRequest({
        method: 'POST',
        path: '/marketing/v3/emails/templates',
        body: templateBody,
      }),
    );
    const data = await (result as Response).json() as { id: string; name: string; state: string };

    await ctx.auditLogger.log({
      user: ctx.user,
      action: 'email_template_creator',
      target: `template:${data.id}`,
      input: { name: input.name, category: input.category, tokenCount: input.personalizationTokens?.length || 0 },
      result: 'success',
    });

    return this.success(
      {
        templateId: data.id,
        name: data.name || input.name,
        status: data.state || 'created',
        previewUrl: `https://app.hubspot.com/email/${portalId}/edit/${data.id}`,
        portalUrl: `https://app.hubspot.com/email/${portalId}/edit/${data.id}`,
        tokenCount: input.personalizationTokens?.length || 0,
        complianceReport: compliance!,
        accessibilityScore,
        renderingCompatibility: {
          outlookSafe: renderingIssues.filter((d) => d.category === 'outlook').length === 0,
          issues: renderingIssues,
        },
        diagnostics,
      },
      start,
      reqs,
    );
  }

  // ── Utility ─────────────────────────────────────────────────────────────

  private escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  private escapeAttr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}

export default new EmailTemplateCreatorSkill();
