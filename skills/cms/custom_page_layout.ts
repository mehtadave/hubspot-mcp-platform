import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

// ─── Constants & Platform Limits ────────────────────────────────────────────

const HUBSPOT_GRID_COLUMNS = 12;
const MAX_NESTING_DEPTH = 3;
const MAX_COLUMNS_PER_ROW = 4;
const MAX_SECTIONS_PER_TEMPLATE = 50;
const MAX_MODULES_PER_TEMPLATE = 200;
const MAX_TEMPLATE_NAME_LENGTH = 200;
const MAX_DOM_DEPTH_RECOMMENDATION = 8;
const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const CSS_CLASS_RE = /^[a-zA-Z_][\w-]*$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEADING_TAG_RE = /<h([1-6])\b/gi;
const IMG_TAG_RE = /<img\b[^>]*>/gi;

/** Standard HubSpot modules available in all CMS tiers. */
const STANDARD_MODULES = new Set([
  'rich_text', 'image', 'cta', 'form', 'video', 'custom_html',
  'heading', 'button', 'divider', 'spacer', 'social_follow',
  'menu', 'logo', 'language_switcher', 'search_input',
  'blog_listing', 'blog_post', 'blog_comments', 'rss_listing',
]);

/** Modules that require CMS Hub Professional or Enterprise. */
const PRO_ONLY_MODULES = new Set([
  'membership_login', 'membership_register', 'payment',
  'dynamic_page_content', 'crm_object_listing',
]);

/** Modules appropriate for each template category (required/recommended). */
const CATEGORY_REQUIRED_SECTIONS: Record<string, string[]> = {
  landing_page: ['hero', 'cta'],
  website_page: ['header', 'main_content', 'footer'],
  blog_post: ['blog_content', 'blog_comments'],
  blog_listing: ['blog_listing'],
  system_404: ['error_message', 'search', 'navigation_help'],
  system_500: ['error_message', 'contact_info'],
  system_search: ['search_input', 'search_results'],
  system_password: ['password_form'],
};

const RESPONSIVE_BREAKPOINTS = {
  desktop: 1200,
  tablet: 768,
  mobile: 480,
} as const;

type Severity = 'error' | 'warning' | 'info';

interface DiagnosticEntry {
  severity: Severity;
  category: string;
  message: string;
}

// ─── Input / Output Schemas ─────────────────────────────────────────────────

const ResponsiveVisibilitySchema = z.object({
  desktop: z.boolean().default(true).describe('Show on desktop (>1200px)'),
  tablet: z.boolean().default(true).describe('Show on tablet (768-1200px)'),
  mobile: z.boolean().default(true).describe('Show on mobile (<768px)'),
}).optional().describe('Responsive visibility per breakpoint');

const SpacingSchema = z.object({
  top: z.string().optional(),
  right: z.string().optional(),
  bottom: z.string().optional(),
  left: z.string().optional(),
}).optional().describe('Spacing (CSS values, e.g. "20px", "2rem")');

const ModuleStylesSchema = z.object({
  backgroundColor: z.string().optional(),
  backgroundGradient: z.string().optional(),
  padding: SpacingSchema,
  margin: SpacingSchema,
  textColor: z.string().optional(),
  textAlignment: z.enum(['left', 'center', 'right']).optional(),
  fontSize: z.string().optional(),
  borderRadius: z.string().optional(),
  border: z.string().optional(),
  maxWidth: z.string().optional(),
  customCss: z.string().max(2000).optional().describe('Custom CSS (max 2000 chars). Avoid !important.'),
  cssClasses: z.array(z.string()).optional().describe('Additional CSS classes'),
}).optional().describe('Module styling overrides');

const ModuleSchema: z.ZodType<ModuleInput> = z.lazy(() => z.object({
  type: z.enum([
    // Standard modules
    'rich_text', 'image', 'cta', 'form', 'video', 'custom_html',
    'heading', 'button', 'divider', 'spacer', 'social_follow',
    'menu', 'logo', 'language_switcher', 'search_input',
    // Blog modules
    'blog_listing', 'blog_post', 'blog_comments', 'rss_listing',
    // Pro/Enterprise modules
    'membership_login', 'membership_register', 'payment',
    'dynamic_page_content', 'crm_object_listing',
    // Custom module reference
    'custom_module',
  ]).describe('Module type'),
  label: z.string().optional().describe('Human-readable label for the module instance'),
  customModulePath: z.string().optional().describe('Path to custom module (required when type is "custom_module")'),
  content: z.record(z.string(), z.unknown()).optional().describe('Module field values / content'),
  styles: ModuleStylesSchema,
  visibility: ResponsiveVisibilitySchema,
  ariaLabel: z.string().optional().describe('ARIA label for accessibility'),
  lazyLoad: z.boolean().default(false).describe('Enable lazy loading (for images/video below the fold)'),
}));

interface ModuleInput {
  type: string;
  label?: string;
  customModulePath?: string;
  content?: Record<string, unknown>;
  styles?: z.infer<typeof ModuleStylesSchema>;
  visibility?: z.infer<typeof ResponsiveVisibilitySchema>;
  ariaLabel?: string;
  lazyLoad?: boolean;
}

const ColumnSchema = z.object({
  width: z.number().int().min(1).max(12).describe('Column span in 12-column grid'),
  modules: z.array(ModuleSchema).min(1).describe('Modules in this column'),
  mobileWidth: z.number().int().min(1).max(12).default(12).describe('Column span on mobile (default: full-width 12)'),
  tabletWidth: z.number().int().min(1).max(12).optional().describe('Column span on tablet'),
  stackOrder: z.number().int().optional().describe('Stacking order on mobile (lower = higher)'),
  verticalAlignment: z.enum(['top', 'middle', 'bottom']).default('top'),
  styles: ModuleStylesSchema,
});

const RowSchema = z.object({
  columns: z.array(ColumnSchema).min(1).max(4).describe('Columns (max 4 per row)'),
  gutter: z.string().default('20px').describe('Gutter width between columns'),
  verticalAlignment: z.enum(['top', 'middle', 'bottom', 'baseline']).default('top'),
  reverseOnMobile: z.boolean().default(false).describe('Reverse column order on mobile'),
  styles: ModuleStylesSchema,
});

const SectionSchema = z.object({
  name: z.string().min(1).describe('Section name (used as anchor ID and HubL label)'),
  type: z.enum(['full_width', 'contained', 'split']).default('contained'),
  rows: z.array(RowSchema).min(1).describe('Rows within this section'),
  backgroundType: z.enum(['color', 'image', 'gradient', 'video', 'none']).default('none'),
  backgroundColor: z.string().optional(),
  backgroundImage: z.string().url().optional(),
  backgroundGradient: z.string().optional(),
  backgroundVideo: z.string().url().optional(),
  backgroundOverlay: z.object({
    color: z.string().optional(),
    opacity: z.number().min(0).max(1).optional(),
  }).optional(),
  padding: SpacingSchema,
  visibility: ResponsiveVisibilitySchema,
  semanticTag: z.enum(['section', 'article', 'aside', 'nav', 'main', 'header', 'footer', 'div']).default('section'),
  ariaLabel: z.string().optional(),
  cssClasses: z.array(z.string()).optional(),
  anchorId: z.string().optional().describe('HTML id attribute for anchor linking'),
});
type SectionInput = z.infer<typeof SectionSchema>;

const GlobalContentSchema = z.object({
  header: z.object({
    enabled: z.boolean().default(true),
    globalGroupName: z.string().default('site_header').describe('HubSpot global group name'),
    sticky: z.boolean().default(false),
    transparent: z.boolean().default(false).describe('Transparent header overlaying hero'),
  }).optional(),
  footer: z.object({
    enabled: z.boolean().default(true),
    globalGroupName: z.string().default('site_footer').describe('HubSpot global group name'),
  }).optional(),
});

const SeoSchema = z.object({
  title: z.string().max(70).optional().describe('Page title (max 70 chars for SERP)'),
  metaDescription: z.string().max(160).optional().describe('Meta description (max 160 chars)'),
  canonicalUrl: z.string().url().optional(),
  noIndex: z.boolean().default(false),
  noFollow: z.boolean().default(false),
  openGraph: z.object({
    title: z.string().optional(),
    description: z.string().optional(),
    image: z.string().url().optional(),
    type: z.enum(['website', 'article', 'product']).default('website'),
  }).optional(),
  twitterCard: z.object({
    card: z.enum(['summary', 'summary_large_image']).default('summary_large_image'),
    title: z.string().optional(),
    description: z.string().optional(),
    image: z.string().url().optional(),
  }).optional(),
  structuredData: z.object({
    type: z.enum(['Organization', 'WebPage', 'Article', 'Product', 'FAQPage', 'BreadcrumbList']).optional(),
    customJsonLd: z.string().optional().describe('Custom JSON-LD string (validated for well-formed JSON)'),
  }).optional(),
  headingHierarchy: z.enum(['strict', 'relaxed']).default('strict').describe('strict = enforce sequential H1->H2->H3; relaxed = allow skips'),
});

const DesignTokensSchema = z.object({
  primaryColor: z.string().optional().describe('Primary brand color (hex)'),
  secondaryColor: z.string().optional(),
  accentColor: z.string().optional(),
  textColor: z.string().default('#33475b'),
  headingColor: z.string().optional(),
  backgroundColor: z.string().default('#ffffff'),
  fontFamily: z.string().default('system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'),
  headingFontFamily: z.string().optional(),
  baseFontSize: z.string().default('16px'),
  lineHeight: z.string().default('1.6'),
  maxContentWidth: z.string().default('1200px'),
  spacingUnit: z.string().default('8px').describe('Base spacing unit for consistent rhythm'),
  borderRadius: z.string().default('4px'),
}).optional().describe('Design tokens applied to the entire template');

const PerformanceSchema = z.object({
  criticalCss: z.boolean().default(true).describe('Inline critical CSS in <head>'),
  lazyLoadBelowFold: z.boolean().default(true).describe('Auto-add loading="lazy" to below-fold media'),
  preconnectDomains: z.array(z.string().url()).optional().describe('Domains to preconnect to'),
  deferNonCriticalJs: z.boolean().default(true),
}).optional();

const Input = z.object({
  name: z.string().min(1).max(MAX_TEMPLATE_NAME_LENGTH).describe('Template name (must be unique in portal)'),
  templateCategory: z.enum([
    'landing_page', 'website_page', 'blog_post', 'blog_listing',
    'system_404', 'system_500', 'system_search', 'system_password',
  ]).describe('Template category (determines required sections and defaults)'),
  slug: z.string().optional().describe('URL slug (lowercase, hyphens). Not applicable for system pages.'),
  cmsTier: z.enum(['free', 'starter', 'professional', 'enterprise']).default('professional')
    .describe('CMS Hub tier. Some features require Professional or Enterprise.'),
  sections: z.array(SectionSchema).min(1).max(MAX_SECTIONS_PER_TEMPLATE)
    .describe('Page sections in display order'),
  globalContent: GlobalContentSchema.optional(),
  seo: SeoSchema.optional(),
  designTokens: DesignTokensSchema,
  performance: PerformanceSchema,
  customHeadHtml: z.string().max(5000).optional().describe('Custom HTML injected into <head>'),
  customFooterHtml: z.string().max(5000).optional().describe('Custom HTML injected before </body>'),
  screenshotDescription: z.string().optional().describe('Human description of the desired layout for preview'),
  dryRun: z.boolean().default(false).describe('Preview template structure and run all checks without creating'),
});
type In = z.infer<typeof Input>;

const DiagnosticSchema = z.object({
  severity: z.enum(['error', 'warning', 'info']),
  category: z.string(),
  message: z.string(),
});

const Output = z.object({
  templateId: z.string(),
  templatePath: z.string().describe('Design Manager path'),
  name: z.string(),
  status: z.string(),
  portalUrl: z.string(),
  previewUrl: z.string(),

  // Template artifacts
  hublTemplate: z.string().describe('Full HubL template source'),
  cssContent: z.string().describe('Associated CSS file content'),
  moduleConfigJson: z.string().optional().describe('Module configuration JSON'),

  // Metrics
  sectionCount: z.number(),
  moduleCount: z.number(),
  estimatedDomDepth: z.number(),

  // Analysis
  diagnostics: z.array(DiagnosticSchema),
  accessibilityScore: z.number().describe('0-100 WCAG 2.1 compliance estimate'),
  seoScore: z.number().describe('0-100 SEO readiness score'),
  performanceHints: z.array(z.string()),

  // Impact / Rollback
  impactAnalysis: z.object({
    pagesAffected: z.number().describe('Number of pages currently using this template path (0 for new)'),
    isNewTemplate: z.boolean(),
  }),
  rollback: z.object({
    deleteEndpoint: z.string(),
    templateId: z.string(),
    instructions: z.string(),
  }).optional().describe('Rollback info (absent in dryRun)'),
});
type Out = z.infer<typeof Output>;

// ─── Skill Implementation ───────────────────────────────────────────────────

class CustomPageLayoutSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'custom_page_layout',
    description:
      'Create production-grade HubSpot CMS page layouts with drag-and-drop areas, responsive 12-column grid, ' +
      'HubL template generation, SEO optimization (Open Graph, structured data, heading hierarchy), ' +
      'WCAG 2.1 accessibility enforcement, Core Web Vitals performance hints, and pre-flight validation. ' +
      'Supports all template categories (landing, website, blog, system pages). Includes dryRun mode.',
    hub: 'cms',
    requiredScopes: ['content', 'cms.pages.read', 'cms.pages.write'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'high',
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
      // ── Pre-flight: CMS tier validation ─────────────────────────────
      const tierDiags = this.validateCmsTier(input);
      diagnostics.push(...tierDiags);

      // ── Pre-flight: structural validation ───────────────────────────
      const structDiags = this.validateStructure(input);
      diagnostics.push(...structDiags);

      // ── Pre-flight: slug validation ─────────────────────────────────
      if (input.slug) {
        if (!SLUG_RE.test(input.slug)) {
          diagnostics.push({
            severity: 'error',
            category: 'preflight',
            message: `Slug "${input.slug}" is invalid. Use lowercase letters, numbers, and hyphens only (e.g., "my-landing-page").`,
          });
        }
      } else if (!input.templateCategory.startsWith('system_')) {
        diagnostics.push({
          severity: 'info',
          category: 'preflight',
          message: 'No slug provided. HubSpot will auto-generate one from the template name.',
        });
      }

      // ── Pre-flight: design token validation ─────────────────────────
      const tokenDiags = this.validateDesignTokens(input.designTokens);
      diagnostics.push(...tokenDiags);

      // ── Pre-flight: CSS class name validation ───────────────────────
      const cssDiags = this.validateCssClasses(input);
      diagnostics.push(...cssDiags);

      // ── Pre-flight: category requirements ───────────────────────────
      const catDiags = this.validateCategoryRequirements(input);
      diagnostics.push(...catDiags);

      // ── Pre-flight: module reference validation ─────────────────────
      const modDiags = this.validateModuleReferences(input);
      diagnostics.push(...modDiags);

      // ── Pre-flight: duplicate name check (API call) ─────────────────
      if (!input.dryRun) {
        reqs++;
        const dupResult = await this.checkDuplicateTemplateName(input.name, ctx);
        if (dupResult) {
          return this.fail('DUPLICATE_TEMPLATE_NAME', dupResult, false, start, reqs);
        }
      }

      // ── Pre-flight: check existing pages on path (impact) ──────────
      let pagesAffected = 0;
      if (!input.dryRun) {
        reqs++;
        pagesAffected = await this.checkPagesUsingTemplate(input.name, ctx);
      }

      // ── Count modules ───────────────────────────────────────────────
      const moduleCount = this.countModules(input.sections);
      if (moduleCount > MAX_MODULES_PER_TEMPLATE) {
        diagnostics.push({
          severity: 'error',
          category: 'platform-limit',
          message: `Template has ${moduleCount} modules, exceeding the recommended maximum of ${MAX_MODULES_PER_TEMPLATE}. This may cause editor performance issues.`,
        });
      }

      // ── Accessibility checks ────────────────────────────────────────
      const a11yDiags = this.checkAccessibility(input);
      diagnostics.push(...a11yDiags);
      const accessibilityScore = this.computeAccessibilityScore(a11yDiags);

      // ── SEO checks ─────────────────────────────────────────────────
      const seoDiags = this.checkSeo(input);
      diagnostics.push(...seoDiags);
      const seoScore = this.computeSeoScore(seoDiags, input);

      // ── Performance analysis ────────────────────────────────────────
      const perfHints = this.analyzePerformance(input);
      const estimatedDomDepth = this.estimateDomDepth(input);

      // ── Best practice enforcement ───────────────────────────────────
      const bpDiags = this.checkBestPractices(input);
      diagnostics.push(...bpDiags);

      // ── Build HubL template ─────────────────────────────────────────
      const hublTemplate = this.buildHublTemplate(input);

      // ── Build CSS ───────────────────────────────────────────────────
      const cssContent = this.buildCssContent(input);

      // ── Build module config ─────────────────────────────────────────
      const moduleConfigJson = JSON.stringify(this.buildModuleConfig(input), null, 2);

      // ── Structured data validation ──────────────────────────────────
      if (input.seo?.structuredData?.customJsonLd) {
        try {
          JSON.parse(input.seo.structuredData.customJsonLd);
        } catch {
          diagnostics.push({
            severity: 'error',
            category: 'seo',
            message: 'Custom JSON-LD structured data is not valid JSON. Fix syntax before deploying.',
          });
        }
      }

      // ── Abort on blocking errors (non-dryRun) ─────────────────────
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

      // ── Dry-run: return analysis without creating ──────────────────
      if (input.dryRun) {
        return this.success(
          {
            templateId: 'dry-run',
            templatePath: `templates/${input.name.replace(/\s+/g, '_').toLowerCase()}.html`,
            name: input.name,
            status: 'preview',
            portalUrl: '',
            previewUrl: '',
            hublTemplate,
            cssContent,
            moduleConfigJson,
            sectionCount: input.sections.length,
            moduleCount,
            estimatedDomDepth,
            diagnostics,
            accessibilityScore,
            seoScore,
            performanceHints: perfHints,
            impactAnalysis: {
              pagesAffected,
              isNewTemplate: pagesAffected === 0,
            },
          },
          start,
          reqs,
        );
      }

      // ── Create template via HubSpot Design Manager API ─────────────
      const templatePath = `templates/${input.name.replace(/\s+/g, '_').toLowerCase()}.html`;

      reqs++;
      const createResult = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/cms/v3/source-code/environment/published/content',
          body: {
            path: templatePath,
            content: hublTemplate,
          },
        }),
      );
      const createData = await (createResult as Response).json() as {
        id: string;
        path: string;
        name: string;
      };

      // Upload associated CSS file
      const cssPath = `templates/${input.name.replace(/\s+/g, '_').toLowerCase()}.css`;
      reqs++;
      await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: '/cms/v3/source-code/environment/published/content',
          body: {
            path: cssPath,
            content: cssContent,
          },
        }),
      );

      // ── Audit log ──────────────────────────────────────────────────
      await ctx.auditLogger.log({
        user: ctx.user,
        action: 'custom_page_layout',
        target: `template:${createData.id}`,
        input: {
          name: input.name,
          category: input.templateCategory,
          sections: input.sections.length,
          modules: moduleCount,
        },
        result: 'success',
      });

      return this.success(
        {
          templateId: createData.id,
          templatePath: createData.path || templatePath,
          name: createData.name || input.name,
          status: 'published',
          portalUrl: `https://app.hubspot.com/design-manager/${portalId}/content/${createData.id}`,
          previewUrl: `https://app.hubspot.com/design-manager/${portalId}/preview/${createData.id}`,
          hublTemplate,
          cssContent,
          moduleConfigJson,
          sectionCount: input.sections.length,
          moduleCount,
          estimatedDomDepth,
          diagnostics,
          accessibilityScore,
          seoScore,
          performanceHints: perfHints,
          impactAnalysis: {
            pagesAffected,
            isNewTemplate: pagesAffected === 0,
          },
          rollback: {
            deleteEndpoint: `/cms/v3/source-code/environment/published/content/${encodeURIComponent(templatePath)}`,
            templateId: createData.id,
            instructions:
              `To rollback: DELETE /cms/v3/source-code/environment/published/content/${encodeURIComponent(templatePath)} ` +
              `and DELETE /cms/v3/source-code/environment/published/content/${encodeURIComponent(cssPath)}. ` +
              `WARNING: ${pagesAffected} page(s) reference this template and will break if deleted.`,
          },
        },
        start,
        reqs,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const isRateLimit = msg.includes('429') || msg.toLowerCase().includes('rate limit');
      const enriched = this.enrichApiError(msg, input);
      return this.fail('HUBSPOT_API_ERROR', enriched, isRateLimit, start, reqs);
    }
  }

  // ── Pre-flight: CMS Tier Validation ───────────────────────────────────

  private validateCmsTier(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];
    const tier = input.cmsTier;

    // Free tier restrictions
    if (tier === 'free') {
      if (input.sections.length > 10) {
        diags.push({
          severity: 'error',
          category: 'cms-tier',
          message: 'CMS Free limits templates to 10 sections. Upgrade to Starter or higher.',
        });
      }
      if (input.templateCategory.startsWith('system_')) {
        diags.push({
          severity: 'error',
          category: 'cms-tier',
          message: 'Custom system pages (404, 500, etc.) require CMS Professional or Enterprise.',
        });
      }
      if (input.globalContent?.header?.sticky || input.globalContent?.header?.transparent) {
        diags.push({
          severity: 'warning',
          category: 'cms-tier',
          message: 'Sticky/transparent header behavior may not be fully editable on CMS Free.',
        });
      }
    }

    if (tier === 'free' || tier === 'starter') {
      if (input.templateCategory === 'blog_post' || input.templateCategory === 'blog_listing') {
        diags.push({
          severity: 'error',
          category: 'cms-tier',
          message: `Blog templates require CMS Professional or Enterprise. Current tier: ${tier}.`,
        });
      }
    }

    // Check for Pro/Enterprise-only modules
    for (const section of input.sections) {
      for (const row of section.rows) {
        for (const col of row.columns) {
          for (const mod of col.modules) {
            if (PRO_ONLY_MODULES.has(mod.type) && (tier === 'free' || tier === 'starter')) {
              diags.push({
                severity: 'error',
                category: 'cms-tier',
                message: `Module "${mod.type}" requires CMS Professional or Enterprise. Current tier: ${tier}.`,
              });
            }
          }
        }
      }
    }

    return diags;
  }

  // ── Pre-flight: Structural Validation ─────────────────────────────────

  private validateStructure(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];
    const sectionNames = new Set<string>();

    for (const section of input.sections) {
      // Unique section names
      if (sectionNames.has(section.name)) {
        diags.push({
          severity: 'error',
          category: 'structure',
          message: `Duplicate section name "${section.name}". Each section must have a unique name for anchor IDs and HubL labels.`,
        });
      }
      sectionNames.add(section.name);

      for (const row of section.rows) {
        // Column width sum must equal 12
        const totalWidth = row.columns.reduce((sum, col) => sum + col.width, 0);
        if (totalWidth !== HUBSPOT_GRID_COLUMNS) {
          diags.push({
            severity: 'error',
            category: 'structure',
            message: `Section "${section.name}": column widths sum to ${totalWidth}, must equal ${HUBSPOT_GRID_COLUMNS}. Columns: [${row.columns.map((c) => c.width).join(', ')}].`,
          });
        }

        // Max columns per row
        if (row.columns.length > MAX_COLUMNS_PER_ROW) {
          diags.push({
            severity: 'error',
            category: 'structure',
            message: `Section "${section.name}": ${row.columns.length} columns exceeds maximum of ${MAX_COLUMNS_PER_ROW} per row.`,
          });
        }

        // Validate mobile widths sum
        const mobileTotal = row.columns.reduce((sum, col) => sum + (col.mobileWidth ?? 12), 0);
        if (mobileTotal > 12 && mobileTotal !== row.columns.length * 12) {
          diags.push({
            severity: 'warning',
            category: 'structure',
            message: `Section "${section.name}": mobile column widths sum to ${mobileTotal}. Columns will wrap, which is fine, but verify the stacking order looks correct.`,
          });
        }

        // Custom module path required
        for (const col of row.columns) {
          for (const mod of col.modules) {
            if (mod.type === 'custom_module' && !mod.customModulePath) {
              diags.push({
                severity: 'error',
                category: 'structure',
                message: `Section "${section.name}": custom_module requires a "customModulePath" (e.g., "custom/modules/my_module").`,
              });
            }
          }
        }
      }
    }

    return diags;
  }

  // ── Pre-flight: Design Token Validation ───────────────────────────────

  private validateDesignTokens(tokens?: z.infer<typeof DesignTokensSchema>): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];
    if (!tokens) return diags;

    const colorFields: [string, string | undefined][] = [
      ['primaryColor', tokens.primaryColor],
      ['secondaryColor', tokens.secondaryColor],
      ['accentColor', tokens.accentColor],
      ['textColor', tokens.textColor],
      ['headingColor', tokens.headingColor],
      ['backgroundColor', tokens.backgroundColor],
    ];

    for (const [field, value] of colorFields) {
      if (value && !HEX_COLOR_RE.test(value)) {
        diags.push({
          severity: 'warning',
          category: 'design-tokens',
          message: `${field} "${value}" is not a valid hex color (#RGB or #RRGGBB). HubSpot editor may reject it.`,
        });
      }
    }

    // Contrast check: text vs background
    if (tokens.textColor && tokens.backgroundColor) {
      const ratio = this.estimateContrastRatio(tokens.textColor, tokens.backgroundColor);
      if (ratio < 4.5) {
        diags.push({
          severity: 'warning',
          category: 'accessibility',
          message: `Text color ${tokens.textColor} on background ${tokens.backgroundColor} has estimated contrast ratio ${ratio.toFixed(1)}:1. WCAG AA requires at least 4.5:1 for normal text.`,
        });
      }
    }

    return diags;
  }

  // ── Pre-flight: CSS Class Validation ──────────────────────────────────

  private validateCssClasses(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];
    const allClasses = new Set<string>();

    for (const section of input.sections) {
      for (const cls of section.cssClasses || []) {
        if (!CSS_CLASS_RE.test(cls)) {
          diags.push({
            severity: 'warning',
            category: 'css',
            message: `CSS class "${cls}" in section "${section.name}" contains invalid characters. Use letters, numbers, hyphens, and underscores.`,
          });
        }
        allClasses.add(cls);
      }
    }

    return diags;
  }

  // ── Pre-flight: Category Requirements ─────────────────────────────────

  private validateCategoryRequirements(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];
    const required = CATEGORY_REQUIRED_SECTIONS[input.templateCategory];
    if (!required) return diags;

    const sectionNames = new Set(input.sections.map((s) => s.name.toLowerCase()));

    for (const req of required) {
      const found = sectionNames.has(req) ||
        [...sectionNames].some((name) => name.includes(req));
      if (!found) {
        diags.push({
          severity: 'info',
          category: 'best-practice',
          message: `Template category "${input.templateCategory}" typically includes a "${req}" section. Consider adding one.`,
        });
      }
    }

    // System page specifics
    if (input.templateCategory === 'system_404') {
      const hasSearchModule = input.sections.some((s) =>
        s.rows.some((r) => r.columns.some((c) => c.modules.some((m) => m.type === 'search_input'))),
      );
      if (!hasSearchModule) {
        diags.push({
          severity: 'info',
          category: 'best-practice',
          message: '404 pages benefit from a search module so visitors can find what they were looking for.',
        });
      }
    }

    return diags;
  }

  // ── Pre-flight: Module Reference Validation ───────────────────────────

  private validateModuleReferences(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];

    for (const section of input.sections) {
      for (const row of section.rows) {
        for (const col of row.columns) {
          for (const mod of col.modules) {
            if (!STANDARD_MODULES.has(mod.type) && !PRO_ONLY_MODULES.has(mod.type) && mod.type !== 'custom_module') {
              diags.push({
                severity: 'warning',
                category: 'modules',
                message: `Module type "${mod.type}" in section "${section.name}" is not a recognized HubSpot standard module. Ensure it exists as a custom module or check the spelling.`,
              });
            }
          }
        }
      }
    }

    return diags;
  }

  // ── Pre-flight: Duplicate Template Name (API) ─────────────────────────

  private async checkDuplicateTemplateName(name: string, ctx: SkillContext): Promise<string | null> {
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'GET',
          path: '/cms/v3/templates',
          qs: { name, limit: 1 },
        }),
      );
      const data = await (result as Response).json() as { total?: number; results?: unknown[] };
      const count = data.total ?? data.results?.length ?? 0;
      if (count > 0) {
        return `A template named "${name}" already exists. Choose a unique name to avoid overwriting.`;
      }
    } catch {
      // Non-fatal: proceed optimistically
    }
    return null;
  }

  // ── Pre-flight: Impact Analysis ───────────────────────────────────────

  private async checkPagesUsingTemplate(templateName: string, ctx: SkillContext): Promise<number> {
    try {
      const path = `templates/${templateName.replace(/\s+/g, '_').toLowerCase()}.html`;
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'GET',
          path: '/cms/v3/pages/site-pages',
          qs: { templatePath: path, limit: 1 },
        }),
      );
      const data = await (result as Response).json() as { total?: number };
      return data.total ?? 0;
    } catch {
      return 0;
    }
  }

  // ── Accessibility Checks ──────────────────────────────────────────────

  private checkAccessibility(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];

    // Skip navigation link
    const hasSkipNav = input.customHeadHtml?.toLowerCase().includes('skip') ||
      input.sections.some((s) => s.rows.some((r) => r.columns.some((c) =>
        c.modules.some((m) => m.type === 'custom_html' &&
          JSON.stringify(m.content).toLowerCase().includes('skip')))));
    if (!hasSkipNav) {
      diags.push({
        severity: 'warning',
        category: 'accessibility',
        message: 'No skip navigation link detected. Add a "Skip to main content" link for keyboard users (WCAG 2.4.1).',
      });
    }

    // ARIA landmarks
    const semanticTags = input.sections.map((s) => s.semanticTag);
    if (!semanticTags.includes('main')) {
      diags.push({
        severity: 'warning',
        category: 'accessibility',
        message: 'No section uses <main> semantic tag. One section should be the main content area (WCAG 1.3.1).',
      });
    }
    if (!semanticTags.includes('nav') && !input.globalContent?.header?.enabled) {
      diags.push({
        severity: 'info',
        category: 'accessibility',
        message: 'No <nav> landmark detected. Navigation should be wrapped in a <nav> element.',
      });
    }

    // Image alt text requirements
    for (const section of input.sections) {
      for (const row of section.rows) {
        for (const col of row.columns) {
          for (const mod of col.modules) {
            if (mod.type === 'image') {
              const alt = mod.content?.alt as string | undefined;
              if (!alt) {
                diags.push({
                  severity: 'warning',
                  category: 'accessibility',
                  message: `Image module in section "${section.name}" has no alt text. Required for screen readers (WCAG 1.1.1).`,
                });
              }
            }
            if (mod.type === 'video' && !mod.ariaLabel) {
              diags.push({
                severity: 'info',
                category: 'accessibility',
                message: `Video module in section "${section.name}" has no ariaLabel. Consider adding one for assistive technology.`,
              });
            }
            // Custom HTML audit
            if (mod.type === 'custom_html' && mod.content?.html) {
              const html = String(mod.content.html);
              IMG_TAG_RE.lastIndex = 0;
              let imgMatch: RegExpExecArray | null;
              while ((imgMatch = IMG_TAG_RE.exec(html)) !== null) {
                if (!/alt\s*=/i.test(imgMatch[0])) {
                  diags.push({
                    severity: 'warning',
                    category: 'accessibility',
                    message: `<img> in custom HTML (section "${section.name}") missing alt attribute.`,
                  });
                }
              }
            }
          }
        }
      }
    }

    // Focus management: check for interactive modules
    const hasForm = input.sections.some((s) =>
      s.rows.some((r) => r.columns.some((c) => c.modules.some((m) => m.type === 'form'))));
    if (hasForm) {
      diags.push({
        severity: 'info',
        category: 'accessibility',
        message: 'Template contains form module(s). Ensure form labels and error messages are accessible.',
      });
    }

    // Touch-friendly spacing check
    for (const section of input.sections) {
      for (const row of section.rows) {
        if (row.columns.length > 2) {
          const hasSmallCol = row.columns.some((c) => c.mobileWidth && c.mobileWidth < 6);
          if (hasSmallCol) {
            diags.push({
              severity: 'warning',
              category: 'accessibility',
              message: `Section "${section.name}": columns narrower than 6 units on mobile may be too small for touch targets (WCAG 2.5.5).`,
            });
          }
        }
      }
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

  // ── SEO Checks ────────────────────────────────────────────────────────

  private checkSeo(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];

    if (!input.seo?.title) {
      diags.push({
        severity: 'warning',
        category: 'seo',
        message: 'No page title configured. Each page should have a unique, descriptive <title> tag (50-60 chars ideal).',
      });
    } else if (input.seo.title.length > 60) {
      diags.push({
        severity: 'info',
        category: 'seo',
        message: `Title "${input.seo.title}" is ${input.seo.title.length} chars. Google typically displays 50-60 characters.`,
      });
    }

    if (!input.seo?.metaDescription) {
      diags.push({
        severity: 'warning',
        category: 'seo',
        message: 'No meta description. Search engines use this for the SERP snippet (120-160 chars ideal).',
      });
    } else if (input.seo.metaDescription.length < 70) {
      diags.push({
        severity: 'info',
        category: 'seo',
        message: `Meta description is only ${input.seo.metaDescription.length} chars. Aim for 120-160 chars for best SERP display.`,
      });
    }

    if (!input.seo?.openGraph) {
      diags.push({
        severity: 'info',
        category: 'seo',
        message: 'No Open Graph meta configured. OG tags improve appearance when shared on Facebook, LinkedIn, etc.',
      });
    }

    if (!input.seo?.twitterCard) {
      diags.push({
        severity: 'info',
        category: 'seo',
        message: 'No Twitter Card meta configured. Twitter Cards improve appearance when shared on Twitter/X.',
      });
    }

    // Heading hierarchy check
    if (input.seo?.headingHierarchy === 'strict') {
      const headings = this.extractHeadingLevels(input);
      if (headings.length > 0 && headings[0] !== 1) {
        diags.push({
          severity: 'warning',
          category: 'seo',
          message: `First heading is H${headings[0]}. Page should start with an H1 for proper document outline.`,
        });
      }
      for (let i = 1; i < headings.length; i++) {
        if (headings[i] > headings[i - 1] + 1) {
          diags.push({
            severity: 'warning',
            category: 'seo',
            message: `Heading hierarchy skips from H${headings[i - 1]} to H${headings[i]}. Use sequential levels for proper document outline.`,
          });
          break;
        }
      }
      const h1Count = headings.filter((h) => h === 1).length;
      if (h1Count > 1) {
        diags.push({
          severity: 'warning',
          category: 'seo',
          message: `Page has ${h1Count} H1 headings. Best practice is to have exactly one H1 per page.`,
        });
      }
    }

    if (input.seo?.canonicalUrl) {
      diags.push({
        severity: 'info',
        category: 'seo',
        message: `Canonical URL set to "${input.seo.canonicalUrl}". Ensure this matches the primary URL to avoid duplicate content.`,
      });
    }

    return diags;
  }

  private computeSeoScore(diags: DiagnosticEntry[], input: In): number {
    let score = 100;
    const seoDiags = diags.filter((d) => d.category === 'seo');
    for (const d of seoDiags) {
      if (d.severity === 'error') score -= 20;
      else if (d.severity === 'warning') score -= 12;
      else score -= 4;
    }
    // Bonus points for having structured data
    if (input.seo?.structuredData) score = Math.min(100, score + 5);
    if (input.seo?.openGraph) score = Math.min(100, score + 3);
    if (input.seo?.twitterCard) score = Math.min(100, score + 2);
    return Math.max(0, Math.min(100, score));
  }

  private extractHeadingLevels(input: In): number[] {
    const levels: number[] = [];
    for (const section of input.sections) {
      for (const row of section.rows) {
        for (const col of row.columns) {
          for (const mod of col.modules) {
            if (mod.type === 'heading') {
              const level = (mod.content?.level as number) ?? 2;
              levels.push(level);
            }
            if (mod.type === 'rich_text' || mod.type === 'custom_html') {
              const html = String(mod.content?.html || mod.content?.body || '');
              HEADING_TAG_RE.lastIndex = 0;
              let match: RegExpExecArray | null;
              while ((match = HEADING_TAG_RE.exec(html)) !== null) {
                levels.push(parseInt(match[1], 10));
              }
            }
          }
        }
      }
    }
    return levels;
  }

  // ── Performance Analysis ──────────────────────────────────────────────

  private analyzePerformance(input: In): string[] {
    const hints: string[] = [];

    // Lazy loading
    let belowFoldImageCount = 0;
    let sectionIdx = 0;
    for (const section of input.sections) {
      for (const row of section.rows) {
        for (const col of row.columns) {
          for (const mod of col.modules) {
            if ((mod.type === 'image' || mod.type === 'video') && sectionIdx > 0) {
              belowFoldImageCount++;
              if (!mod.lazyLoad && input.performance?.lazyLoadBelowFold) {
                // Auto-handled
              } else if (!mod.lazyLoad) {
                hints.push(`Consider lazy loading ${mod.type} in section "${section.name}" (below the fold).`);
              }
            }
          }
        }
      }
      sectionIdx++;
    }

    if (belowFoldImageCount > 5) {
      hints.push(`${belowFoldImageCount} images/videos below the fold. Lazy loading is critical for Largest Contentful Paint (LCP).`);
    }

    // DOM depth
    const domDepth = this.estimateDomDepth(input);
    if (domDepth > MAX_DOM_DEPTH_RECOMMENDATION) {
      hints.push(`Estimated DOM depth is ${domDepth}. Keep under ${MAX_DOM_DEPTH_RECOMMENDATION} for better Interaction to Next Paint (INP).`);
    }

    // Critical CSS
    if (input.performance?.criticalCss) {
      hints.push('Critical CSS will be inlined in <head> for faster First Contentful Paint (FCP).');
    }

    // Preconnect
    if (input.performance?.preconnectDomains?.length) {
      hints.push(`Preconnect hints added for ${input.performance.preconnectDomains.length} domain(s).`);
    }

    // Module count
    const moduleCount = this.countModules(input.sections);
    if (moduleCount > 50) {
      hints.push(`${moduleCount} modules may slow the page editor. Consider using fewer, more flexible modules.`);
    }

    // Background video warning
    for (const section of input.sections) {
      if (section.backgroundType === 'video') {
        hints.push(`Section "${section.name}" uses a background video. This significantly impacts LCP and Cumulative Layout Shift (CLS). Consider a static image with a play button.`);
      }
    }

    return hints;
  }

  private estimateDomDepth(input: In): number {
    // html > body > wrapper > dnd_area > section > row > column > module
    let base = 4; // html, body, wrapper, dnd_area
    let maxNesting = 0;
    for (const section of input.sections) {
      let depth = 1; // section
      for (const row of section.rows) {
        depth = 2; // section + row
        for (const col of row.columns) {
          depth = 3; // section + row + column
          for (const mod of col.modules) {
            const modDepth = mod.type === 'custom_html' ? 5 : 2;
            maxNesting = Math.max(maxNesting, depth + modDepth);
          }
        }
      }
    }
    return base + maxNesting;
  }

  // ── Best Practice Enforcement ─────────────────────────────────────────

  private checkBestPractices(input: In): DiagnosticEntry[] {
    const diags: DiagnosticEntry[] = [];

    // Nesting depth
    for (const section of input.sections) {
      if (section.rows.length > MAX_NESTING_DEPTH) {
        diags.push({
          severity: 'warning',
          category: 'best-practice',
          message: `Section "${section.name}" has ${section.rows.length} rows. Consider splitting into multiple sections for better editor UX (max recommended: ${MAX_NESTING_DEPTH}).`,
        });
      }
    }

    // Section naming conventions
    for (const section of input.sections) {
      if (section.name.length < 2) {
        diags.push({
          severity: 'warning',
          category: 'best-practice',
          message: `Section name "${section.name}" is too short. Use descriptive names like "hero_banner" or "feature_grid".`,
        });
      }
      if (/\s/.test(section.name)) {
        diags.push({
          severity: 'warning',
          category: 'best-practice',
          message: `Section name "${section.name}" contains spaces. Use underscores or hyphens (e.g., "hero_section").`,
        });
      }
    }

    // CTA placement
    const ctaModules = input.sections.flatMap((s, idx) =>
      s.rows.flatMap((r) => r.columns.flatMap((c) =>
        c.modules.filter((m) => m.type === 'cta' || m.type === 'button').map((m) => ({ mod: m, sectionIdx: idx })))),
    );
    if (ctaModules.length === 0 && input.templateCategory === 'landing_page') {
      diags.push({
        severity: 'warning',
        category: 'best-practice',
        message: 'Landing page has no CTA or button module. Landing pages should have at least one clear call-to-action.',
      });
    }
    if (ctaModules.length > 0 && !ctaModules.some((c) => c.sectionIdx < 2)) {
      diags.push({
        severity: 'info',
        category: 'best-practice',
        message: 'First CTA appears below the second section. Consider placing a CTA above the fold for better conversion.',
      });
    }

    // Consistent spacing system
    const tokens = input.designTokens;
    if (tokens?.spacingUnit) {
      diags.push({
        severity: 'info',
        category: 'best-practice',
        message: `Using spacing unit "${tokens.spacingUnit}". All padding/margins should be multiples of this unit for visual consistency.`,
      });
    }

    // Mobile-first check
    const allMobileWidths = input.sections.flatMap((s) =>
      s.rows.flatMap((r) => r.columns.map((c) => c.mobileWidth)));
    const hasCustomMobile = allMobileWidths.some((w) => w !== undefined && w !== 12);
    if (!hasCustomMobile && input.sections.length > 2) {
      diags.push({
        severity: 'info',
        category: 'best-practice',
        message: 'All columns default to full-width on mobile. Consider custom mobile widths for side-by-side layouts on larger phones.',
      });
    }

    return diags;
  }

  // ── HubL Template Generation ──────────────────────────────────────────

  private buildHublTemplate(input: In): string {
    const parts: string[] = [];
    const tokens = input.designTokens;
    const templateSlug = input.name.replace(/\s+/g, '_').toLowerCase();

    // Template annotation
    parts.push(`<!--
  Template: ${this.escapeHtml(input.name)}
  Category: ${input.templateCategory}
  Generated by: custom_page_layout skill
  Grid: ${HUBSPOT_GRID_COLUMNS}-column responsive
-->`);

    // Template type annotation for HubSpot
    parts.push(`{% comment %}
  templateType: page
  isAvailableForNewContent: true
  label: ${this.escapeHtml(input.name)}
  screenshotPreviewUrl: ""
{% endcomment %}`);

    // Extend base template
    parts.push('');
    parts.push('<!DOCTYPE html>');
    parts.push('<html lang="en">');
    parts.push('<head>');
    parts.push('  <meta charset="utf-8">');
    parts.push('  <meta name="viewport" content="width=device-width, initial-scale=1.0">');
    parts.push(`  <title>{{ page_meta.html_title || "${this.escapeHtml(input.seo?.title || input.name)}" }}</title>`);
    parts.push('  <meta name="description" content="{{ page_meta.meta_description }}">');

    // Canonical URL
    parts.push('  {% if page_meta.canonical_url %}');
    parts.push('  <link rel="canonical" href="{{ page_meta.canonical_url }}">');
    parts.push('  {% endif %}');

    // Robots meta
    if (input.seo?.noIndex || input.seo?.noFollow) {
      const robotsContent = [
        input.seo?.noIndex ? 'noindex' : '',
        input.seo?.noFollow ? 'nofollow' : '',
      ].filter(Boolean).join(', ');
      parts.push(`  <meta name="robots" content="${robotsContent}">`);
    }

    // Open Graph
    if (input.seo?.openGraph) {
      const og = input.seo.openGraph;
      parts.push('');
      parts.push('  <!-- Open Graph -->');
      parts.push(`  <meta property="og:type" content="${og.type || 'website'}">`);
      parts.push(`  <meta property="og:title" content="{{ page_meta.html_title || "${this.escapeAttr(og.title || '')}" }}">`);
      parts.push(`  <meta property="og:description" content="{{ page_meta.meta_description || "${this.escapeAttr(og.description || '')}" }}">`);
      if (og.image) {
        parts.push(`  <meta property="og:image" content="${this.escapeAttr(og.image)}">`);
      }
      parts.push('  <meta property="og:url" content="{{ request.full_url }}">');
    }

    // Twitter Card
    if (input.seo?.twitterCard) {
      const tc = input.seo.twitterCard;
      parts.push('');
      parts.push('  <!-- Twitter Card -->');
      parts.push(`  <meta name="twitter:card" content="${tc.card || 'summary_large_image'}">`);
      if (tc.title) parts.push(`  <meta name="twitter:title" content="${this.escapeAttr(tc.title)}">`);
      if (tc.description) parts.push(`  <meta name="twitter:description" content="${this.escapeAttr(tc.description)}">`);
      if (tc.image) parts.push(`  <meta name="twitter:image" content="${this.escapeAttr(tc.image)}">`);
    }

    // Structured data (JSON-LD)
    if (input.seo?.structuredData) {
      parts.push('');
      parts.push('  <!-- Structured Data -->');
      if (input.seo.structuredData.customJsonLd) {
        parts.push('  <script type="application/ld+json">');
        parts.push(`  ${input.seo.structuredData.customJsonLd}`);
        parts.push('  </script>');
      } else if (input.seo.structuredData.type) {
        parts.push('  <script type="application/ld+json">');
        parts.push(`  {`);
        parts.push(`    "@context": "https://schema.org",`);
        parts.push(`    "@type": "${input.seo.structuredData.type}",`);
        parts.push(`    "name": "{{ page_meta.html_title }}",`);
        parts.push(`    "url": "{{ request.full_url }}"`);
        parts.push(`  }`);
        parts.push('  </script>');
      }
    }

    // Preconnect hints
    if (input.performance?.preconnectDomains?.length) {
      parts.push('');
      parts.push('  <!-- Preconnect -->');
      for (const domain of input.performance.preconnectDomains) {
        parts.push(`  <link rel="preconnect" href="${this.escapeAttr(domain)}">`);
      }
    }

    // Require CSS
    parts.push('');
    parts.push(`  {% require_css %}`);
    parts.push(`    <link rel="stylesheet" href="{{ get_asset_url("templates/${templateSlug}.css") }}">`);
    parts.push(`  {% end_require_css %}`);

    // Critical CSS
    if (input.performance?.criticalCss) {
      parts.push('');
      parts.push('  <!-- Critical CSS (inlined for FCP) -->');
      parts.push('  <style>');
      parts.push(this.buildCriticalCss(input));
      parts.push('  </style>');
    }

    // Custom head HTML
    if (input.customHeadHtml) {
      parts.push('');
      parts.push('  <!-- Custom Head HTML -->');
      parts.push(`  ${input.customHeadHtml}`);
    }

    // HubSpot required tags
    parts.push('');
    parts.push('  {{ standard_header_includes }}');
    parts.push('</head>');

    // Body
    parts.push('<body>');

    // Skip navigation
    parts.push('  <!-- Skip Navigation (WCAG 2.4.1) -->');
    parts.push('  <a href="#main-content" class="skip-nav">Skip to main content</a>');

    // Global header
    if (input.globalContent?.header?.enabled !== false) {
      const headerGroup = input.globalContent?.header?.globalGroupName || 'site_header';
      parts.push('');
      parts.push('  <!-- Global Header -->');
      parts.push(`  {% global_partial path="${headerGroup}" %}`);
    }

    // DnD area
    parts.push('');
    parts.push('  {% dnd_area "main_content_area" %}');

    // Sections
    let firstMainSection = true;
    for (const section of input.sections) {
      parts.push('');
      parts.push(this.buildHublSection(section, input, firstMainSection));
      if (section.semanticTag === 'main' || firstMainSection) {
        firstMainSection = false;
      }
    }

    parts.push('');
    parts.push('  {% end_dnd_area %}');

    // Global footer
    if (input.globalContent?.footer?.enabled !== false) {
      const footerGroup = input.globalContent?.footer?.globalGroupName || 'site_footer';
      parts.push('');
      parts.push('  <!-- Global Footer -->');
      parts.push(`  {% global_partial path="${footerGroup}" %}`);
    }

    // Custom footer HTML
    if (input.customFooterHtml) {
      parts.push('');
      parts.push('  <!-- Custom Footer HTML -->');
      parts.push(`  ${input.customFooterHtml}`);
    }

    // Deferred JS
    if (input.performance?.deferNonCriticalJs) {
      parts.push('');
      parts.push('  {% require_js position="footer" %}');
      parts.push('  {% end_require_js %}');
    }

    // HubSpot required footer
    parts.push('');
    parts.push('  {{ standard_footer_includes }}');
    parts.push('</body>');
    parts.push('</html>');

    return parts.join('\n');
  }

  private buildHublSection(section: SectionInput, input: In, isFirst: boolean): string {
    const parts: string[] = [];
    const sectionId = section.anchorId || section.name.replace(/\s+/g, '_').toLowerCase();
    const isFullWidth = section.type === 'full_width';
    const maxWidth = input.designTokens?.maxContentWidth || '1200px';

    // Section wrapper with semantic tag
    const semanticTag = section.semanticTag || 'section';
    const mainId = isFirst ? ' id="main-content"' : '';
    const ariaAttr = section.ariaLabel ? ` aria-label="${this.escapeAttr(section.ariaLabel)}"` : '';
    const classAttr = section.cssClasses?.length ? ` ${section.cssClasses.join(' ')}` : '';

    // Responsive visibility
    const visClasses = this.buildVisibilityClasses(section.visibility);
    const allClasses = `layout-section section--${sectionId}${classAttr}${visClasses}`;

    parts.push(`    {# Section: ${section.name} #}`);
    parts.push(`    {% dnd_section`);
    parts.push(`      label="${this.escapeAttr(section.name)}"`);
    parts.push(`      max_width=${isFullWidth ? '"100%"' : `"${maxWidth}"`}`);

    // Background
    if (section.backgroundType === 'color' && section.backgroundColor) {
      parts.push(`      background_color="${section.backgroundColor}"`);
    } else if (section.backgroundType === 'image' && section.backgroundImage) {
      parts.push(`      background_image={"backgroundUrl":"${this.escapeAttr(section.backgroundImage)}","backgroundSize":"cover","backgroundPosition":"center"}`);
    } else if (section.backgroundType === 'gradient' && section.backgroundGradient) {
      parts.push(`      background_gradient="${this.escapeAttr(section.backgroundGradient)}"`);
    }

    // Padding
    if (section.padding) {
      const p = section.padding;
      parts.push(`      padding={"top":"${p.top || '40px'}","right":"${p.right || '20px'}","bottom":"${p.bottom || '40px'}","left":"${p.left || '20px'}"}`);
    }

    parts.push(`    %}`);

    // Wrap content in semantic element via raw HTML
    parts.push(`    <${semanticTag}${mainId} class="${allClasses}"${ariaAttr}>`);

    // Background overlay
    if (section.backgroundOverlay && section.backgroundOverlay.color) {
      parts.push(`      <div class="section-overlay" style="background:${section.backgroundOverlay.color};opacity:${section.backgroundOverlay.opacity ?? 0.5};"></div>`);
    }

    // Background video
    if (section.backgroundType === 'video' && section.backgroundVideo) {
      parts.push(`      <div class="section-bg-video">`);
      parts.push(`        <video autoplay muted loop playsinline aria-hidden="true">`);
      parts.push(`          <source src="${this.escapeAttr(section.backgroundVideo)}" type="video/mp4">`);
      parts.push(`        </video>`);
      parts.push(`      </div>`);
    }

    // Rows
    for (const row of section.rows) {
      parts.push(this.buildHublRow(row, section.name, input));
    }

    parts.push(`    </${semanticTag}>`);
    parts.push(`    {% end_dnd_section %}`);

    return parts.join('\n');
  }

  private buildHublRow(row: z.infer<typeof RowSchema>, sectionName: string, input: In): string {
    const parts: string[] = [];
    const reverseClass = row.reverseOnMobile ? ' row--reverse-mobile' : '';

    parts.push(`      {% dnd_row`);
    parts.push(`        vertical_alignment="${row.verticalAlignment}"`);
    parts.push(`      %}`);
    parts.push(`      <div class="layout-row${reverseClass}" style="display:flex;flex-wrap:wrap;gap:${row.gutter};">`);

    for (const col of row.columns) {
      parts.push(this.buildHublColumn(col, sectionName, input));
    }

    parts.push(`      </div>`);
    parts.push(`      {% end_dnd_row %}`);

    return parts.join('\n');
  }

  private buildHublColumn(col: z.infer<typeof ColumnSchema>, sectionName: string, input: In): string {
    const parts: string[] = [];
    const desktopPct = ((col.width / 12) * 100).toFixed(4);
    const mobilePct = (((col.mobileWidth ?? 12) / 12) * 100).toFixed(4);
    const tabletPct = col.tabletWidth ? ((col.tabletWidth / 12) * 100).toFixed(4) : desktopPct;

    parts.push(`        {% dnd_column`);
    parts.push(`          width=${col.width}`);
    parts.push(`          vertical_alignment="${col.verticalAlignment}"`);
    parts.push(`        %}`);
    parts.push(`        <div class="layout-column" style="flex:0 0 ${desktopPct}%;max-width:${desktopPct}%;" data-mobile-width="${mobilePct}%" data-tablet-width="${tabletPct}%">`);

    let moduleIdx = 0;
    for (const mod of col.modules) {
      parts.push(this.buildHublModule(mod, sectionName, moduleIdx, input));
      moduleIdx++;
    }

    parts.push(`        </div>`);
    parts.push(`        {% end_dnd_column %}`);

    return parts.join('\n');
  }

  private buildHublModule(mod: ModuleInput, sectionName: string, idx: number, input: In): string {
    const parts: string[] = [];
    const label = mod.label || `${sectionName}_${mod.type}_${idx}`;
    const visClasses = this.buildVisibilityClasses(mod.visibility);
    const ariaAttr = mod.ariaLabel ? ` aria-label="${this.escapeAttr(mod.ariaLabel)}"` : '';
    const cssClasses = mod.styles?.cssClasses?.join(' ') || '';
    const allClasses = `module module--${mod.type}${visClasses}${cssClasses ? ' ' + cssClasses : ''}`;

    // Lazy loading attribute for images/video
    const isMedia = mod.type === 'image' || mod.type === 'video';
    const shouldLazy = mod.lazyLoad || (isMedia && input.performance?.lazyLoadBelowFold);

    if (mod.type === 'custom_module' && mod.customModulePath) {
      parts.push(`          {% dnd_module`);
      parts.push(`            path="${this.escapeAttr(mod.customModulePath)}"`);
      parts.push(`            label="${this.escapeAttr(label)}"`);
      parts.push(`          %}`);
      // Pass content as module fields
      if (mod.content) {
        for (const [key, value] of Object.entries(mod.content)) {
          parts.push(`            {% module_attribute "${key}" %}${JSON.stringify(value)}{% end_module_attribute %}`);
        }
      }
      parts.push(`          {% end_dnd_module %}`);
    } else {
      parts.push(`          {% dnd_module`);
      parts.push(`            path="@hubspot/${mod.type}"`);
      parts.push(`            label="${this.escapeAttr(label)}"`);

      // Pass module-specific fields
      if (mod.type === 'rich_text' && mod.content?.html) {
        parts.push(`            html="${this.escapeAttr(String(mod.content.html))}"`);
      } else if (mod.type === 'image' && mod.content) {
        if (mod.content.src) parts.push(`            img={"src":"${this.escapeAttr(String(mod.content.src))}","alt":"${this.escapeAttr(String(mod.content.alt || ''))}","loading":"${shouldLazy ? 'lazy' : 'eager'}"}`);
      } else if (mod.type === 'heading' && mod.content) {
        const level = mod.content.level || 2;
        parts.push(`            heading_text="${this.escapeAttr(String(mod.content.text || ''))}"`);
        parts.push(`            heading_level="h${level}"`);
      } else if (mod.type === 'cta' && mod.content) {
        if (mod.content.guid) parts.push(`            cta_guid="${this.escapeAttr(String(mod.content.guid))}"`);
      } else if (mod.type === 'form' && mod.content) {
        if (mod.content.formId) parts.push(`            form={"form_id":"${this.escapeAttr(String(mod.content.formId))}","response_type":"redirect"}`);
      } else if (mod.type === 'video' && mod.content) {
        if (mod.content.url) parts.push(`            video_url="${this.escapeAttr(String(mod.content.url))}"`);
      } else if (mod.type === 'button' && mod.content) {
        if (mod.content.text) parts.push(`            button_text="${this.escapeAttr(String(mod.content.text))}"`);
        if (mod.content.url) parts.push(`            button_link={"url":{"href":"${this.escapeAttr(String(mod.content.url))}"}}`);
      }

      // Styles
      if (mod.styles) {
        const styleObj = this.buildModuleStyleObj(mod.styles);
        if (Object.keys(styleObj).length > 0) {
          parts.push(`            styles=${JSON.stringify(styleObj)}`);
        }
      }

      parts.push(`          %}`);
      parts.push(`          {% end_dnd_module %}`);
    }

    return parts.join('\n');
  }

  private buildModuleStyleObj(styles: NonNullable<ModuleInput['styles']>): Record<string, unknown> {
    const obj: Record<string, unknown> = {};
    if (styles.backgroundColor) obj['background_color'] = { color: styles.backgroundColor };
    if (styles.textColor) obj['text_color'] = { color: styles.textColor };
    if (styles.textAlignment) obj['alignment'] = styles.textAlignment;
    if (styles.padding) {
      obj['spacing'] = {
        padding: {
          top: styles.padding.top || '0px',
          right: styles.padding.right || '0px',
          bottom: styles.padding.bottom || '0px',
          left: styles.padding.left || '0px',
        },
      };
    }
    return obj;
  }

  // ── CSS Generation ────────────────────────────────────────────────────

  private buildCssContent(input: In): string {
    const tokens = input.designTokens;
    const parts: string[] = [];

    parts.push('/* ─── Design Tokens (CSS Custom Properties) ───────────────────── */');
    parts.push(':root {');
    if (tokens?.primaryColor) parts.push(`  --color-primary: ${tokens.primaryColor};`);
    if (tokens?.secondaryColor) parts.push(`  --color-secondary: ${tokens.secondaryColor};`);
    if (tokens?.accentColor) parts.push(`  --color-accent: ${tokens.accentColor};`);
    parts.push(`  --color-text: ${tokens?.textColor || '#33475b'};`);
    if (tokens?.headingColor) parts.push(`  --color-heading: ${tokens.headingColor};`);
    parts.push(`  --color-bg: ${tokens?.backgroundColor || '#ffffff'};`);
    parts.push(`  --font-body: ${tokens?.fontFamily || 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'};`);
    if (tokens?.headingFontFamily) parts.push(`  --font-heading: ${tokens.headingFontFamily};`);
    parts.push(`  --font-size-base: ${tokens?.baseFontSize || '16px'};`);
    parts.push(`  --line-height: ${tokens?.lineHeight || '1.6'};`);
    parts.push(`  --max-content-width: ${tokens?.maxContentWidth || '1200px'};`);
    parts.push(`  --spacing-unit: ${tokens?.spacingUnit || '8px'};`);
    parts.push(`  --border-radius: ${tokens?.borderRadius || '4px'};`);
    parts.push('}');

    parts.push('');
    parts.push('/* ─── Reset & Base ────────────────────────────────────────────── */');
    parts.push('*, *::before, *::after { box-sizing: border-box; }');
    parts.push('body {');
    parts.push('  margin: 0;');
    parts.push('  padding: 0;');
    parts.push('  font-family: var(--font-body);');
    parts.push('  font-size: var(--font-size-base);');
    parts.push('  line-height: var(--line-height);');
    parts.push('  color: var(--color-text);');
    parts.push('  background-color: var(--color-bg);');
    parts.push('  -webkit-font-smoothing: antialiased;');
    parts.push('  -moz-osx-font-smoothing: grayscale;');
    parts.push('}');

    parts.push('');
    parts.push('/* ─── Skip Navigation ─────────────────────────────────────────── */');
    parts.push('.skip-nav {');
    parts.push('  position: absolute;');
    parts.push('  top: -100%;');
    parts.push('  left: 50%;');
    parts.push('  transform: translateX(-50%);');
    parts.push('  padding: 12px 24px;');
    parts.push('  background: var(--color-primary, #0091ae);');
    parts.push('  color: #fff;');
    parts.push('  text-decoration: none;');
    parts.push('  font-weight: bold;');
    parts.push('  z-index: 10000;');
    parts.push('  border-radius: 0 0 var(--border-radius) var(--border-radius);');
    parts.push('}');
    parts.push('.skip-nav:focus {');
    parts.push('  top: 0;');
    parts.push('}');

    parts.push('');
    parts.push('/* ─── Layout ──────────────────────────────────────────────────── */');
    parts.push('.layout-section {');
    parts.push('  position: relative;');
    parts.push('  width: 100%;');
    parts.push('}');
    parts.push('.layout-row {');
    parts.push('  display: flex;');
    parts.push('  flex-wrap: wrap;');
    parts.push('  max-width: var(--max-content-width);');
    parts.push('  margin: 0 auto;');
    parts.push('  padding: 0 var(--spacing-unit);');
    parts.push('}');
    parts.push('.layout-column {');
    parts.push('  min-height: 1px;');
    parts.push('}');

    // Section overlay
    parts.push('');
    parts.push('.section-overlay {');
    parts.push('  position: absolute;');
    parts.push('  inset: 0;');
    parts.push('  z-index: 0;');
    parts.push('  pointer-events: none;');
    parts.push('}');
    parts.push('.layout-section > *:not(.section-overlay):not(.section-bg-video) {');
    parts.push('  position: relative;');
    parts.push('  z-index: 1;');
    parts.push('}');

    // Background video
    parts.push('');
    parts.push('.section-bg-video {');
    parts.push('  position: absolute;');
    parts.push('  inset: 0;');
    parts.push('  overflow: hidden;');
    parts.push('  z-index: 0;');
    parts.push('}');
    parts.push('.section-bg-video video {');
    parts.push('  width: 100%;');
    parts.push('  height: 100%;');
    parts.push('  object-fit: cover;');
    parts.push('}');

    // Headings
    parts.push('');
    parts.push('/* ─── Typography ──────────────────────────────────────────────── */');
    parts.push('h1, h2, h3, h4, h5, h6 {');
    if (tokens?.headingFontFamily) parts.push('  font-family: var(--font-heading);');
    if (tokens?.headingColor) parts.push('  color: var(--color-heading);');
    parts.push('  line-height: 1.2;');
    parts.push('  margin-top: 0;');
    parts.push('}');
    parts.push('img { max-width: 100%; height: auto; }');

    // Focus styles
    parts.push('');
    parts.push('/* ─── Focus Styles (WCAG 2.4.7) ──────────────────────────────── */');
    parts.push(':focus-visible {');
    parts.push('  outline: 3px solid var(--color-primary, #0091ae);');
    parts.push('  outline-offset: 2px;');
    parts.push('}');

    // Responsive visibility
    parts.push('');
    parts.push('/* ─── Responsive Visibility ───────────────────────────────────── */');

    // Section-specific styles
    for (const section of input.sections) {
      const sectionId = section.anchorId || section.name.replace(/\s+/g, '_').toLowerCase();
      if (section.styles?.customCss) {
        parts.push('');
        parts.push(`/* Section: ${section.name} */`);
        parts.push(`.section--${sectionId} {`);
        parts.push(`  ${section.styles.customCss}`);
        parts.push('}');
      }
    }

    // Responsive breakpoints (mobile-first)
    parts.push('');
    parts.push('/* ─── Mobile-First Responsive ─────────────────────────────────── */');

    // Mobile (base)
    parts.push(`@media (max-width: ${RESPONSIVE_BREAKPOINTS.tablet - 1}px) {`);
    parts.push('  .layout-column { flex: 0 0 100% !important; max-width: 100% !important; }');
    parts.push('  .layout-row { gap: calc(var(--spacing-unit) * 2) !important; }');
    parts.push('  .row--reverse-mobile { flex-direction: column-reverse; }');
    parts.push('  .hide-mobile { display: none !important; }');
    parts.push('}');

    // Tablet
    parts.push(`@media (min-width: ${RESPONSIVE_BREAKPOINTS.tablet}px) and (max-width: ${RESPONSIVE_BREAKPOINTS.desktop - 1}px) {`);
    parts.push('  .layout-column {');
    parts.push('    flex-basis: attr(data-tablet-width) !important;');
    parts.push('    max-width: attr(data-tablet-width) !important;');
    parts.push('  }');
    parts.push('  .hide-tablet { display: none !important; }');
    parts.push('}');

    // Desktop
    parts.push(`@media (min-width: ${RESPONSIVE_BREAKPOINTS.desktop}px) {`);
    parts.push('  .hide-desktop { display: none !important; }');
    parts.push('}');

    return parts.join('\n');
  }

  private buildCriticalCss(input: In): string {
    const tokens = input.designTokens;
    const lines: string[] = [];
    lines.push(`    body { margin:0; font-family:${tokens?.fontFamily || 'system-ui, sans-serif'}; color:${tokens?.textColor || '#33475b'}; background:${tokens?.backgroundColor || '#fff'}; }`);
    lines.push(`    .skip-nav { position:absolute; top:-100%; left:50%; transform:translateX(-50%); padding:12px 24px; background:${tokens?.primaryColor || '#0091ae'}; color:#fff; z-index:10000; }`);
    lines.push(`    .skip-nav:focus { top:0; }`);
    lines.push(`    .layout-section { position:relative; width:100%; }`);
    lines.push(`    .layout-row { display:flex; flex-wrap:wrap; max-width:${tokens?.maxContentWidth || '1200px'}; margin:0 auto; }`);
    lines.push(`    img { max-width:100%; height:auto; }`);
    return lines.join('\n');
  }

  // ── Module Config ─────────────────────────────────────────────────────

  private buildModuleConfig(input: In): Record<string, unknown> {
    const modules: Record<string, unknown>[] = [];
    for (const section of input.sections) {
      for (const row of section.rows) {
        for (const col of row.columns) {
          for (const mod of col.modules) {
            modules.push({
              type: mod.type,
              label: mod.label || `${section.name}_${mod.type}`,
              section: section.name,
              customModulePath: mod.customModulePath || null,
              content: mod.content || {},
              lazyLoad: mod.lazyLoad || false,
            });
          }
        }
      }
    }
    return {
      templateName: input.name,
      category: input.templateCategory,
      totalModules: modules.length,
      totalSections: input.sections.length,
      modules,
    };
  }

  // ── Visibility Helper ─────────────────────────────────────────────────

  private buildVisibilityClasses(visibility?: { desktop?: boolean; tablet?: boolean; mobile?: boolean }): string {
    if (!visibility) return '';
    const classes: string[] = [];
    if (visibility.desktop === false) classes.push('hide-desktop');
    if (visibility.tablet === false) classes.push('hide-tablet');
    if (visibility.mobile === false) classes.push('hide-mobile');
    return classes.length > 0 ? ' ' + classes.join(' ') : '';
  }

  // ── Utility ───────────────────────────────────────────────────────────

  private countModules(sections: SectionInput[]): number {
    let count = 0;
    for (const section of sections) {
      for (const row of section.rows) {
        for (const col of row.columns) {
          count += col.modules.length;
        }
      }
    }
    return count;
  }

  private escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  private escapeAttr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /**
   * Rough contrast ratio estimation using relative luminance.
   * Returns an approximate WCAG contrast ratio for two hex colors.
   */
  private estimateContrastRatio(fg: string, bg: string): number {
    const lum = (hex: string): number => {
      const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
        || hex.match(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i);
      if (!m) return 0;
      const expand = m[1].length === 1;
      const channels = [m[1], m[2], m[3]].map((c) => {
        const val = parseInt(expand ? c + c : c, 16) / 255;
        return val <= 0.04045 ? val / 12.92 : Math.pow((val + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const l1 = lum(fg);
    const l2 = lum(bg);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  /**
   * Enrich raw API error messages with actionable context.
   */
  private enrichApiError(msg: string, input: In): string {
    if (msg.includes('401') || msg.toLowerCase().includes('unauthorized')) {
      return `Authentication failed. Ensure your HubSpot API key or OAuth token has the "content" and "cms.pages.write" scopes. Original: ${msg}`;
    }
    if (msg.includes('403') || msg.toLowerCase().includes('forbidden')) {
      return `Access denied. Your CMS Hub tier (${input.cmsTier}) may not support this operation, or the API token lacks permission. Original: ${msg}`;
    }
    if (msg.includes('404')) {
      return `Endpoint not found. This may indicate the CMS API version has changed or the template path is invalid. Original: ${msg}`;
    }
    if (msg.includes('409') || msg.toLowerCase().includes('conflict')) {
      return `Conflict: a template with path "templates/${input.name.replace(/\s+/g, '_').toLowerCase()}.html" may already exist. Use a unique name. Original: ${msg}`;
    }
    if (msg.includes('429') || msg.toLowerCase().includes('rate limit')) {
      return `HubSpot rate limit exceeded. The request is retryable after a brief delay. Original: ${msg}`;
    }
    if (msg.includes('500') || msg.includes('502') || msg.includes('503')) {
      return `HubSpot server error. This is retryable. If persistent, check HubSpot status page. Original: ${msg}`;
    }
    return msg;
  }
}

export default new CustomPageLayoutSkill();
