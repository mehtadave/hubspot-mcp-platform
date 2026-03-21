#!/usr/bin/env python3
"""Generate customer-facing PDF for HubSpot MCP Platform."""

from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.colors import HexColor, white, black
from reportlab.lib.units import inch
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    PageBreak, HRFlowable, KeepTogether
)
from reportlab.platypus.flowables import Flowable
from datetime import datetime


# ── Brand Colors ──────────────────────────────────────────────
ORANGE = HexColor("#FF7A59")       # HubSpot orange
DARK = HexColor("#2D3E50")         # Dark navy
MEDIUM = HexColor("#516F90")       # Medium blue-gray
LIGHT_BG = HexColor("#F5F8FA")     # Light background
WHITE = white
GREEN = HexColor("#00BDA5")        # Teal/green accent
LIGHT_ORANGE = HexColor("#FFF1ED") # Light orange background


class ColorBlock(Flowable):
    """A colored rectangle block for section headers."""
    def __init__(self, width, height, color, text="", text_color=white, font_size=24):
        Flowable.__init__(self)
        self.width = width
        self.height = height
        self.color = color
        self.text = text
        self.text_color = text_color
        self.font_size = font_size

    def draw(self):
        self.canv.setFillColor(self.color)
        self.canv.roundRect(0, 0, self.width, self.height, 8, fill=1, stroke=0)
        if self.text:
            self.canv.setFillColor(self.text_color)
            self.canv.setFont("Helvetica-Bold", self.font_size)
            self.canv.drawString(24, self.height / 2 - self.font_size / 3, self.text)


def build_styles():
    styles = getSampleStyleSheet()

    styles.add(ParagraphStyle(
        'CoverTitle', parent=styles['Title'],
        fontSize=36, leading=44, textColor=DARK,
        spaceAfter=8, fontName='Helvetica-Bold', alignment=TA_LEFT
    ))
    styles.add(ParagraphStyle(
        'CoverSub', parent=styles['Normal'],
        fontSize=16, leading=22, textColor=MEDIUM,
        spaceAfter=30, fontName='Helvetica'
    ))
    styles.add(ParagraphStyle(
        'SectionTitle', parent=styles['Heading1'],
        fontSize=22, leading=28, textColor=DARK,
        spaceBefore=24, spaceAfter=12, fontName='Helvetica-Bold'
    ))
    styles.add(ParagraphStyle(
        'SubSection', parent=styles['Heading2'],
        fontSize=15, leading=20, textColor=ORANGE,
        spaceBefore=16, spaceAfter=8, fontName='Helvetica-Bold'
    ))
    styles.add(ParagraphStyle(
        'BodyText2', parent=styles['Normal'],
        fontSize=10.5, leading=16, textColor=DARK,
        spaceAfter=8, fontName='Helvetica'
    ))
    styles.add(ParagraphStyle(
        'BulletItem', parent=styles['Normal'],
        fontSize=10.5, leading=16, textColor=DARK,
        leftIndent=20, spaceAfter=4, fontName='Helvetica',
        bulletFontName='Helvetica', bulletFontSize=10.5
    ))
    styles.add(ParagraphStyle(
        'TableHeader', parent=styles['Normal'],
        fontSize=10, leading=14, textColor=WHITE,
        fontName='Helvetica-Bold', alignment=TA_CENTER
    ))
    styles.add(ParagraphStyle(
        'TableCell', parent=styles['Normal'],
        fontSize=9.5, leading=13, textColor=DARK,
        fontName='Helvetica'
    ))
    styles.add(ParagraphStyle(
        'TableCellCenter', parent=styles['Normal'],
        fontSize=9.5, leading=13, textColor=DARK,
        fontName='Helvetica', alignment=TA_CENTER
    ))
    styles.add(ParagraphStyle(
        'CalloutText', parent=styles['Normal'],
        fontSize=10.5, leading=16, textColor=DARK,
        fontName='Helvetica', leftIndent=12, rightIndent=12,
        spaceBefore=8, spaceAfter=8
    ))
    styles.add(ParagraphStyle(
        'FooterStyle', parent=styles['Normal'],
        fontSize=8, leading=10, textColor=MEDIUM,
        fontName='Helvetica', alignment=TA_CENTER
    ))
    styles.add(ParagraphStyle(
        'StepNumber', parent=styles['Normal'],
        fontSize=13, leading=18, textColor=ORANGE,
        fontName='Helvetica-Bold', spaceBefore=12, spaceAfter=4
    ))
    styles.add(ParagraphStyle(
        'SmallNote', parent=styles['Normal'],
        fontSize=9, leading=13, textColor=MEDIUM,
        fontName='Helvetica-Oblique', spaceAfter=6
    ))
    return styles


def add_header_footer(canvas_obj, doc):
    canvas_obj.saveState()
    # Header line
    canvas_obj.setStrokeColor(ORANGE)
    canvas_obj.setLineWidth(2)
    canvas_obj.line(doc.leftMargin, letter[1] - 40, letter[0] - doc.rightMargin, letter[1] - 40)
    canvas_obj.setFont("Helvetica-Bold", 8)
    canvas_obj.setFillColor(MEDIUM)
    canvas_obj.drawString(doc.leftMargin, letter[1] - 36, "HubSpot MCP Platform")
    canvas_obj.drawRightString(letter[0] - doc.rightMargin, letter[1] - 36, "Technical & Product Guide")
    # Footer
    canvas_obj.setFont("Helvetica", 8)
    canvas_obj.setFillColor(MEDIUM)
    canvas_obj.drawCentredString(letter[0] / 2, 30, f"Page {doc.page}")
    canvas_obj.drawRightString(letter[0] - doc.rightMargin, 30, "Confidential")
    canvas_obj.restoreState()


def make_callout(text, styles, bg_color=LIGHT_ORANGE):
    """Create a callout box."""
    t = Table([[Paragraph(text, styles['CalloutText'])]], colWidths=[6.2*inch])
    t.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), bg_color),
        ('ROUNDEDCORNERS', [6, 6, 6, 6]),
        ('LEFTPADDING', (0, 0), (-1, -1), 14),
        ('RIGHTPADDING', (0, 0), (-1, -1), 14),
        ('TOPPADDING', (0, 0), (-1, -1), 10),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 10),
    ]))
    return t


def make_comparison_table(styles):
    """Build the comparison table."""
    hdr = styles['TableHeader']
    cell = styles['TableCell']
    cc = styles['TableCellCenter']

    data = [
        [Paragraph("<b>Capability</b>", hdr),
         Paragraph("<b>HubSpot Native Connector</b>", hdr),
         Paragraph("<b>Your MCP Platform</b>", hdr)],

        [Paragraph("Built by", cell), Paragraph("HubSpot (1st party)", cc), Paragraph("You (open-source)", cc)],
        [Paragraph("Total skills / actions", cell), Paragraph("Basic CRUD on standard objects", cc), Paragraph("<b>35 production-grade skills</b>", cc)],
        [Paragraph("Custom objects", cell), Paragraph("Not supported", cc), Paragraph("Full support", cc)],
        [Paragraph("Workflows / Automation", cell), Paragraph("Not supported", cc), Paragraph("Full builder with branching, triggers, conditions", cc)],
        [Paragraph("Data quality / Dedup", cell), Paragraph("Not available", cc), Paragraph("Fuzzy matching, Soundex, confidence scoring", cc)],
        [Paragraph("Analytics / Strategy", cell), Paragraph("Basic engagement history", cc), Paragraph("GTM, ICP, TAM/SAM/SOM, portal audit, intent scoring", cc)],
        [Paragraph("Email cadences", cell), Paragraph("Log emails only", cc), Paragraph("Build cadences with spam scoring, CAN-SPAM, GDPR", cc)],
        [Paragraph("CMS / Templates", cell), Paragraph("Not available", cc), Paragraph("Page layouts, email templates, HubL, WCAG", cc)],
        [Paragraph("Reports / Dashboards", cell), Paragraph("Not available", cc), Paragraph("Custom builder with cross-object joins", cc)],
        [Paragraph("Safety: dryRun mode", cell), Paragraph("No", cc), Paragraph("<b>Every skill</b>", cc)],
        [Paragraph("Safety: RBAC + approvals", cell), Paragraph("No", cc), Paragraph("<b>Yes</b>", cc)],
        [Paragraph("Safety: audit logging", cell), Paragraph("No", cc), Paragraph("<b>Yes</b>", cc)],
        [Paragraph("Bulk operations limit", cell), Paragraph("10 records", cc), Paragraph("100 per batch, paginated", cc)],
        [Paragraph("Requires paid Claude plan", cell), Paragraph("Yes (Pro/Max/Team/Enterprise)", cc), Paragraph("No - works with free Claude Desktop", cc)],
        [Paragraph("Data stays local", cell), Paragraph("No - flows through Anthropic servers", cc), Paragraph("<b>Yes - runs on your machine</b>", cc)],
        [Paragraph("Extensible", cell), Paragraph("No", cc), Paragraph("Yes - add your own skills", cc)],
    ]

    col_widths = [2.0*inch, 2.1*inch, 2.5*inch]
    t = Table(data, colWidths=col_widths, repeatRows=1)

    style_cmds = [
        ('BACKGROUND', (0, 0), (-1, 0), DARK),
        ('TEXTCOLOR', (0, 0), (-1, 0), WHITE),
        ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
        ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.5, HexColor("#DEE5EC")),
        ('LEFTPADDING', (0, 0), (-1, -1), 8),
        ('RIGHTPADDING', (0, 0), (-1, -1), 8),
        ('TOPPADDING', (0, 0), (-1, -1), 6),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
    ]
    # Alternating row colors
    for i in range(1, len(data)):
        if i % 2 == 0:
            style_cmds.append(('BACKGROUND', (0, i), (-1, i), LIGHT_BG))
    # Highlight "Your MCP Platform" column lightly
    for i in range(1, len(data)):
        style_cmds.append(('BACKGROUND', (2, i), (2, i),
                           HexColor("#F0FAF8") if i % 2 == 0 else HexColor("#E8F6F3")))

    t.setStyle(TableStyle(style_cmds))
    return t


def make_skills_table(styles):
    """Build the skills inventory table."""
    hdr = styles['TableHeader']
    cell = styles['TableCell']
    cc = styles['TableCellCenter']

    data = [
        [Paragraph("<b>Hub</b>", hdr), Paragraph("<b>Skill</b>", hdr), Paragraph("<b>What It Does</b>", hdr)],
    ]

    skills = [
        ("CRM", "Contact Management", "Create, update, search, and associate contacts with full validation"),
        ("CRM", "Company Management", "Manage company records with domain dedup and hierarchy"),
        ("CRM", "Deal Pipeline", "Create and move deals through stages with amount validation"),
        ("CRM", "Ticket Management", "Create and manage support tickets across pipelines"),
        ("CRM", "Custom Fields & Objects", "Create properties and custom objects with type-matrix validation, reserved name protection, naming conventions"),
        ("CRM", "Batch Upsert", "Bulk create/update up to 100 records with conflict resolution"),
        ("CRM", "Smart Search", "Cross-object search with filters, associations, and pagination"),
        ("CRM", "Association Manager", "Link records across objects with labeled associations"),

        ("Marketing", "Campaign Launcher", "Build and launch campaigns with UTM tracking"),
        ("Marketing", "List Builder", "Create smart/static lists with complex filter logic"),
        ("Marketing", "Form Creator", "Build forms with field validation and progressive profiling"),
        ("Marketing", "Email Template Creator", "Design templates with CAN-SPAM compliance, Outlook VML, WCAG accessibility"),
        ("Marketing", "Intent & Website Visitors", "Score visitor intent with 12 signals, behavioral segmentation, CRM enrichment"),

        ("Sales", "Quote Generator", "Generate quotes with line items and approval workflows"),
        ("Sales", "Meeting Scheduler", "Configure booking links with round-robin and availability"),
        ("Sales", "Cold Email Cadence", "Build cadences with spam scoring, CAN-SPAM/GDPR, deliverability analysis"),

        ("Service", "Knowledge Base", "Manage articles with categories and SEO"),
        ("Service", "Feedback Surveys", "Create NPS/CSAT/CES surveys with branching"),
        ("Service", "SLA Manager", "Define and monitor SLA policies"),

        ("CMS", "Blog Manager", "Create/manage blog posts with SEO optimization"),
        ("CMS", "Custom Page Layout", "Build HubL templates with 12-column grid, WCAG 2.1, SEO/performance scoring"),

        ("Operations", "Workflow Builder", "Build automations with branching, operator validation, portal limit checks"),
        ("Operations", "Data Sync", "Map and sync fields across integrated systems"),
        ("Operations", "Dedup & Data Quality", "Multi-strategy fuzzy matching, confidence scoring, remediation plans"),
        ("Operations", "Report & Dashboard Builder", "Custom reports with cross-object joins, visualization optimization"),
        ("Operations", "Import/Export", "Bulk data import with field mapping and validation"),
        ("Operations", "Property Manager", "Audit and manage properties across objects"),
        ("Operations", "Lifecycle Automation", "Automate contact lifecycle stage transitions"),

        ("Strategy", "GTM Strategy", "Data-driven go-to-market with revenue analysis, channel scoring, competitive intel"),
        ("Strategy", "ICP Finder", "Statistical ICP analysis with TAM/SAM/SOM, negative ICP, expansion detection"),
        ("Strategy", "Portal Health Audit", "9-dimension audit with Gini coefficient, remediation roadmap, health scoring"),
    ]

    current_hub = ""
    for hub, skill, desc in skills:
        hub_display = hub if hub != current_hub else ""
        current_hub = hub
        data.append([
            Paragraph(f"<b>{hub_display}</b>" if hub_display else "", cell),
            Paragraph(skill, cell),
            Paragraph(desc, cell),
        ])

    col_widths = [0.9*inch, 1.6*inch, 4.1*inch]
    t = Table(data, colWidths=col_widths, repeatRows=1)

    style_cmds = [
        ('BACKGROUND', (0, 0), (-1, 0), DARK),
        ('TEXTCOLOR', (0, 0), (-1, 0), WHITE),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('GRID', (0, 0), (-1, -1), 0.5, HexColor("#DEE5EC")),
        ('LEFTPADDING', (0, 0), (-1, -1), 6),
        ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
    ]
    for i in range(1, len(data)):
        if i % 2 == 0:
            style_cmds.append(('BACKGROUND', (0, i), (-1, i), LIGHT_BG))

    t.setStyle(TableStyle(style_cmds))
    return t


def build_pdf():
    output_path = "/Users/davemehta/Desktop/Husbpot Skills/HubSpot_MCP_Platform_Guide.pdf"
    doc = SimpleDocTemplate(
        output_path, pagesize=letter,
        leftMargin=0.75*inch, rightMargin=0.75*inch,
        topMargin=0.7*inch, bottomMargin=0.6*inch
    )
    styles = build_styles()
    story = []

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # COVER PAGE
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(Spacer(1, 1.5*inch))
    story.append(ColorBlock(6.5*inch, 4, ORANGE))
    story.append(Spacer(1, 20))
    story.append(Paragraph("HubSpot MCP Platform", styles['CoverTitle']))
    story.append(Paragraph(
        "AI-Powered HubSpot Administration<br/>"
        "Product Guide, Comparison & Implementation Manual",
        styles['CoverSub']
    ))
    story.append(Spacer(1, 12))
    story.append(HRFlowable(width="60%", thickness=1, color=ORANGE))
    story.append(Spacer(1, 20))
    story.append(Paragraph(
        f"Version 1.0 &nbsp;&bull;&nbsp; {datetime.now().strftime('%B %Y')}",
        styles['SmallNote']
    ))
    story.append(Spacer(1, 40))
    story.append(make_callout(
        "<b>What is this?</b><br/><br/>"
        "An open-source platform that gives AI agents (like Claude) the ability to manage your "
        "HubSpot portal like an experienced administrator &mdash; with built-in safety rails, "
        "compliance checks, and best-practice enforcement.<br/><br/>"
        "35 production-grade skills across CRM, Marketing, Sales, Service, CMS, Operations, and Strategy.",
        styles
    ))

    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # TABLE OF CONTENTS
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(Paragraph("Table of Contents", styles['SectionTitle']))
    story.append(Spacer(1, 12))
    toc_items = [
        "1. What Is the HubSpot MCP Platform?",
        "2. How It Works (Architecture)",
        "3. Complete Skills Inventory (35 Skills)",
        "4. HubSpot Native Connector vs. This Platform",
        "5. Key Advantages",
        "6. Safety & Compliance Features",
        "7. Step-by-Step Implementation Guide",
        "8. Frequently Asked Questions",
    ]
    for item in toc_items:
        story.append(Paragraph(item, ParagraphStyle(
            'TOC', parent=styles['BodyText2'], fontSize=12, leading=20,
            textColor=DARK, leftIndent=20
        )))
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 1: WHAT IS IT
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "1. What Is the HubSpot MCP Platform?", WHITE, 16))
    story.append(Spacer(1, 16))
    story.append(Paragraph(
        "The HubSpot MCP Platform is an open-source server that connects AI assistants (like Claude) "
        "to your HubSpot portal. It uses the <b>Model Context Protocol (MCP)</b> &mdash; an open standard "
        "created by Anthropic &mdash; to let AI agents safely read and write your HubSpot data.",
        styles['BodyText2']
    ))
    story.append(Spacer(1, 8))
    story.append(Paragraph(
        "Unlike basic connectors that just read and write records, this platform thinks like an "
        "<b>experienced HubSpot administrator</b>. Every skill validates inputs, checks compliance, "
        "warns about best practices, and asks for human approval before making changes.",
        styles['BodyText2']
    ))
    story.append(Spacer(1, 8))

    key_points = [
        "<b>35 production-grade skills</b> across 7 hubs (CRM, Marketing, Sales, Service, CMS, Operations, Strategy)",
        "<b>Safety-first design</b> &mdash; dryRun mode, RBAC, audit logging, human-in-the-loop approvals",
        "<b>Your data stays local</b> &mdash; the server runs on your machine and calls HubSpot's API directly",
        "<b>Free to use</b> &mdash; works with the free Claude Desktop app, no paid AI subscription required",
        "<b>Extensible</b> &mdash; add your own custom skills using the BaseSkill pattern",
    ]
    for pt in key_points:
        story.append(Paragraph(pt, styles['BulletItem'], bulletText="\u2022"))
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 2: HOW IT WORKS
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "2. How It Works", WHITE, 16))
    story.append(Spacer(1, 16))
    story.append(Paragraph(
        "The platform sits between your AI assistant and HubSpot. Here's the flow:",
        styles['BodyText2']
    ))
    story.append(Spacer(1, 12))

    # Architecture diagram as a table
    arch_data = [
        [Paragraph("<b>You</b><br/>Ask Claude to do something in HubSpot", styles['TableCellCenter'])],
        [Paragraph("<font color='#FF7A59' size='14'>&darr;</font>", ParagraphStyle('arrow', alignment=TA_CENTER, fontSize=14))],
        [Paragraph("<b>Claude Desktop</b><br/>AI assistant that understands your request", styles['TableCellCenter'])],
        [Paragraph("<font color='#FF7A59' size='14'>&darr;</font> <font size='8' color='#516F90'>MCP Protocol</font>", ParagraphStyle('arrow', alignment=TA_CENTER, fontSize=14))],
        [Paragraph("<b>Your MCP Server</b> (this platform)<br/>Validates, checks compliance, runs pre-flight checks", styles['TableCellCenter'])],
        [Paragraph("<font color='#FF7A59' size='14'>&darr;</font> <font size='8' color='#516F90'>HubSpot API</font>", ParagraphStyle('arrow', alignment=TA_CENTER, fontSize=14))],
        [Paragraph("<b>Your HubSpot Portal</b><br/>Your actual CRM data (contacts, deals, workflows, etc.)", styles['TableCellCenter'])],
    ]
    arch_table = Table(arch_data, colWidths=[4.5*inch])
    arch_style = [
        ('ALIGN', (0, 0), (-1, -1), 'CENTER'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
    ]
    for i in [0, 2, 4, 6]:
        arch_style.append(('BACKGROUND', (0, i), (-1, i), LIGHT_BG))
        arch_style.append(('BOX', (0, i), (-1, i), 1, HexColor("#DEE5EC")))
        arch_style.append(('TOPPADDING', (0, i), (-1, i), 10))
        arch_style.append(('BOTTOMPADDING', (0, i), (-1, i), 10))
    arch_table.setStyle(TableStyle(arch_style))
    story.append(arch_table)

    story.append(Spacer(1, 16))
    story.append(make_callout(
        "<b>Key point:</b> Your HubSpot credentials (API keys) stay on your machine. "
        "The AI assistant never sees your password &mdash; it only communicates with the MCP server, "
        "which handles authentication separately.",
        styles, bg_color=HexColor("#E8F6F3")
    ))

    story.append(Spacer(1, 16))
    story.append(Paragraph("<b>What makes this different from a basic API wrapper:</b>", styles['BodyText2']))
    smart_points = [
        "<b>Pre-flight validation</b> &mdash; checks for duplicate names, portal limits, required fields, and naming conventions before making any API call",
        "<b>Best-practice enforcement</b> &mdash; warns about HubSpot anti-patterns (e.g., too many workflow branches, spam trigger words in emails, missing unsubscribe links)",
        "<b>dryRun mode</b> &mdash; every skill can simulate what it would do without actually changing anything, so you can review before committing",
        "<b>Enriched errors</b> &mdash; instead of cryptic API error codes, you get plain-language explanations with suggested fixes",
        "<b>Rollback context</b> &mdash; after every change, the skill returns the exact API endpoints you'd need to undo it",
    ]
    for pt in smart_points:
        story.append(Paragraph(pt, styles['BulletItem'], bulletText="\u2022"))
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 3: SKILLS INVENTORY
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "3. Complete Skills Inventory", WHITE, 16))
    story.append(Spacer(1, 16))
    story.append(Paragraph(
        "The platform includes 35 skills organized into 7 hubs. Each skill is production-grade with "
        "full input/output validation, dryRun mode, pre-flight checks, and enriched error handling.",
        styles['BodyText2']
    ))
    story.append(Spacer(1, 12))
    story.append(make_skills_table(styles))
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 4: COMPARISON
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "4. Native Connector vs. This Platform", WHITE, 16))
    story.append(Spacer(1, 16))
    story.append(Paragraph(
        "HubSpot offers an official connector for Claude that provides basic read/write access to standard "
        "CRM objects. Here is how it compares to this platform:",
        styles['BodyText2']
    ))
    story.append(Spacer(1, 12))
    story.append(make_comparison_table(styles))
    story.append(Spacer(1, 16))

    story.append(make_callout(
        "<b>Bottom line:</b> HubSpot's connector is a basic read/write bridge. This platform is an "
        "AI-powered HubSpot administrator that validates, checks compliance, and asks permission "
        "before making changes &mdash; covering areas the native connector simply cannot.",
        styles
    ))
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 5: KEY ADVANTAGES
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "5. Key Advantages", WHITE, 16))
    story.append(Spacer(1, 16))

    advantages = [
        ("Thinks Like an Admin, Not a Script",
         "Every skill embeds the knowledge of an experienced HubSpot administrator. It knows about "
         "portal limits (1,000 properties per object), naming conventions (snake_case), reserved system "
         "fields, and HubSpot tier restrictions. It doesn't just execute &mdash; it advises."),
        ("Strategy & Analytics Built In",
         "Go beyond CRUD operations. Analyze your closed-won deals to find your Ideal Customer Profile, "
         "estimate your Total Addressable Market, audit your portal health across 9 dimensions, score "
         "website visitor intent, and generate data-driven GTM strategies."),
        ("Production-Grade Data Quality",
         "The deduplication skill uses multiple matching strategies (exact, normalized, phonetic/Soundex, "
         "domain grouping, phone normalization) with confidence scoring. It detects disposable emails, "
         "corrects common domain typos, and identifies bot/spam patterns &mdash; without ever deleting data."),
        ("Compliance by Default",
         "Email skills automatically check for CAN-SPAM and GDPR compliance (unsubscribe links, physical "
         "address, honest subject lines). The cold email cadence builder runs a 0-100 spam score and blocks "
         "creation if compliance requirements aren't met."),
        ("Zero Risk with dryRun",
         "Every single skill supports dryRun mode. Run the full pre-flight validation, see exactly what "
         "would be created or changed, review the output &mdash; and nothing touches your HubSpot portal "
         "until you explicitly approve."),
        ("Your Data, Your Machine",
         "The MCP server runs locally on your computer. Your HubSpot API credentials never leave your "
         "machine. Data flows directly from HubSpot's API to your local server &mdash; no third-party "
         "servers in between."),
    ]
    for title, desc in advantages:
        story.append(Paragraph(title, styles['SubSection']))
        story.append(Paragraph(desc, styles['BodyText2']))
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 6: SAFETY
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "6. Safety & Compliance Features", WHITE, 16))
    story.append(Spacer(1, 16))

    safety_data = [
        [Paragraph("<b>Feature</b>", styles['TableHeader']),
         Paragraph("<b>What It Does</b>", styles['TableHeader'])],
        [Paragraph("dryRun Mode", styles['TableCell']),
         Paragraph("Simulates the entire operation without making changes. Returns full output preview, validation results, and impact analysis.", styles['TableCell'])],
        [Paragraph("Pre-flight Validation", styles['TableCell']),
         Paragraph("Checks for duplicates, portal limits, naming conflicts, required fields, and platform restrictions before any API call.", styles['TableCell'])],
        [Paragraph("RBAC", styles['TableCell']),
         Paragraph("Role-Based Access Control limits which skills each user or team can execute.", styles['TableCell'])],
        [Paragraph("Human-in-the-Loop", styles['TableCell']),
         Paragraph("Configurable approval workflows require human confirmation before high-impact operations.", styles['TableCell'])],
        [Paragraph("Audit Logging", styles['TableCell']),
         Paragraph("Every skill execution is logged with timestamp, user, inputs, outputs, and status.", styles['TableCell'])],
        [Paragraph("PII Masking", styles['TableCell']),
         Paragraph("Sensitive fields (email, phone, address) are masked in logs and can be redacted from AI context.", styles['TableCell'])],
        [Paragraph("Rollback Context", styles['TableCell']),
         Paragraph("After every write operation, the skill returns the exact API call needed to undo the change.", styles['TableCell'])],
        [Paragraph("Rate Limiting", styles['TableCell']),
         Paragraph("Built-in rate limiter (p-queue) respects HubSpot's API limits to prevent throttling.", styles['TableCell'])],
        [Paragraph("Enriched Errors", styles['TableCell']),
         Paragraph("HTTP errors are translated into plain-language messages with likely causes and suggested fixes.", styles['TableCell'])],
    ]
    safety_table = Table(safety_data, colWidths=[1.8*inch, 4.8*inch], repeatRows=1)
    safety_table.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), DARK),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('GRID', (0, 0), (-1, -1), 0.5, HexColor("#DEE5EC")),
        ('LEFTPADDING', (0, 0), (-1, -1), 8),
        ('RIGHTPADDING', (0, 0), (-1, -1), 8),
        ('TOPPADDING', (0, 0), (-1, -1), 6),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
    ] + [('BACKGROUND', (0, i), (-1, i), LIGHT_BG) for i in range(2, len(safety_data), 2)]))
    story.append(safety_table)
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 7: IMPLEMENTATION GUIDE
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "7. Step-by-Step Implementation Guide", WHITE, 16))
    story.append(Spacer(1, 16))
    story.append(make_callout(
        "<b>Estimated time:</b> 15-20 minutes &nbsp;&bull;&nbsp; "
        "<b>Technical skill required:</b> Beginner-friendly &nbsp;&bull;&nbsp; "
        "<b>What you need:</b> A computer, a HubSpot account, and an internet connection",
        styles, bg_color=HexColor("#E8F6F3")
    ))
    story.append(Spacer(1, 12))

    steps = [
        ("Step 1: Install the Prerequisites",
         "You need two free programs installed on your computer:",
         [
             "<b>Node.js</b> (version 18 or newer) &mdash; Download from <font color='#FF7A59'>nodejs.org</font>. "
             "Choose the LTS version. Run the installer and follow the prompts.",
             "<b>Claude Desktop</b> &mdash; Download from <font color='#FF7A59'>claude.ai/download</font>. "
             "Install and sign in with a free or paid Anthropic account.",
         ],
         "To verify Node.js is installed, open your Terminal (Mac) or Command Prompt (Windows) and type: "
         "<font face='Courier' color='#516F90'>node --version</font>. You should see a version number like v18.x.x or higher."),

        ("Step 2: Download the Platform",
         "Open Terminal / Command Prompt and run these commands one at a time:",
         [
             "<font face='Courier' color='#516F90'>git clone https://github.com/mehtadave/hubspot-mcp-platform.git</font>",
             "<font face='Courier' color='#516F90'>cd hubspot-mcp-platform</font>",
             "<font face='Courier' color='#516F90'>npm install</font>",
         ],
         "If you don't have git, you can also download the ZIP file from the GitHub page and extract it."),

        ("Step 3: Create a HubSpot Private App",
         "This gives the platform permission to access your HubSpot portal.",
         [
             "Log in to your HubSpot account",
             "Go to <b>Settings</b> (gear icon, top right)",
             "In the left sidebar, click <b>Integrations</b> then <b>Private Apps</b>",
             "Click <b>Create a private app</b>",
             "Name it something like \"MCP Platform\"",
             "Go to the <b>Scopes</b> tab and enable these permissions:<br/>"
             "&nbsp;&nbsp;&bull; <b>CRM:</b> crm.objects.contacts, crm.objects.companies, crm.objects.deals (read/write)<br/>"
             "&nbsp;&nbsp;&bull; <b>CMS:</b> content (read/write)<br/>"
             "&nbsp;&nbsp;&bull; <b>Automation:</b> automation (read/write)<br/>"
             "&nbsp;&nbsp;&bull; <b>Analytics:</b> analytics.read",
             "Click <b>Create app</b> and copy the <b>Access Token</b> shown on screen",
         ],
         "Keep this token private &mdash; it grants access to your HubSpot data."),

        ("Step 4: Configure Your Credentials",
         "Tell the platform how to connect to your HubSpot portal.",
         [
             "In the project folder, find the file called <font face='Courier' color='#516F90'>.env.example</font>",
             "Make a copy of it and rename the copy to <font face='Courier' color='#516F90'>.env</font>",
             "Open <font face='Courier' color='#516F90'>.env</font> in any text editor (Notepad, TextEdit, VS Code)",
             "Paste your HubSpot access token next to <font face='Courier' color='#516F90'>HUBSPOT_ACCESS_TOKEN=</font>",
             "Save and close the file",
         ],
         "The .env file is listed in .gitignore, so your token will never be accidentally uploaded to GitHub."),

        ("Step 5: Connect to Claude Desktop",
         "Tell Claude Desktop where to find your MCP server.",
         [
             "Open Claude Desktop",
             "Go to <b>Settings</b> (click your name, bottom left, then Settings)",
             "Click <b>Developer</b>, then <b>Edit Config</b>",
             "This opens a JSON file. Replace its contents with the configuration below, "
             "updating the path to match where you downloaded the project:",
         ],
         None),

        ("Step 6: Test It Out",
         "Restart Claude Desktop, then try these example prompts:",
         [
             "\"Search for all contacts created in the last 30 days\"",
             "\"Run a portal health audit in dryRun mode\"",
             "\"Create a new contact property called 'preferred_language' (dryRun: true)\"",
             "\"Analyze my closed-won deals and find my ICP\"",
             "\"Build a cold email cadence for product demos (dryRun: true)\"",
         ],
         "Always start with dryRun mode to see what would happen before making real changes."),
    ]

    for title, intro, items, note in steps:
        story.append(Paragraph(title, styles['StepNumber']))
        story.append(Paragraph(intro, styles['BodyText2']))
        for item in items:
            story.append(Paragraph(item, styles['BulletItem'], bulletText="\u2022"))
        if note:
            story.append(Spacer(1, 4))
            story.append(Paragraph(note, styles['SmallNote']))
        story.append(Spacer(1, 8))

    # Config JSON block
    story.append(Paragraph("<b>Claude Desktop configuration (Step 5):</b>", styles['BodyText2']))
    config_text = (
        '{\n'
        '  "mcpServers": {\n'
        '    "hubspot-platform": {\n'
        '      "command": "node",\n'
        '      "args": ["path/to/hubspot-mcp-platform/mcp-server/index.js"],\n'
        '      "env": {\n'
        '        "HUBSPOT_ACCESS_TOKEN": "your-token-here"\n'
        '      }\n'
        '    }\n'
        '  }\n'
        '}'
    )
    config_style = ParagraphStyle(
        'CodeBlock', parent=styles['Normal'],
        fontName='Courier', fontSize=9, leading=13,
        textColor=DARK, leftIndent=16, spaceAfter=12,
        backColor=LIGHT_BG
    )
    for line in config_text.split('\n'):
        display_line = line.replace(' ', '&nbsp;').replace('<', '&lt;').replace('>', '&gt;')
        story.append(Paragraph(display_line, config_style))

    story.append(Spacer(1, 8))
    story.append(make_callout(
        "<b>Tip:</b> Replace <font face='Courier'>path/to/hubspot-mcp-platform</font> with the actual "
        "folder path on your computer. On Mac, you can drag the folder into Terminal to get the full path.",
        styles, bg_color=HexColor("#E8F6F3")
    ))
    story.append(PageBreak())

    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # SECTION 8: FAQ
    # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    story.append(ColorBlock(6.5*inch, 36, DARK, "8. Frequently Asked Questions", WHITE, 16))
    story.append(Spacer(1, 16))

    faqs = [
        ("Will this delete any of my HubSpot data?",
         "No. The platform is designed with a safety-first approach. No skill has a mass-delete capability. "
         "The deduplication skill identifies bad data and recommends fixes, but never deletes records. "
         "Every write operation provides rollback information so you can undo changes if needed."),

        ("Do I need a paid HubSpot plan?",
         "The platform works with any HubSpot tier, including the free CRM. However, some skills require "
         "features only available on paid plans (e.g., workflows require Marketing/Sales Hub Professional, "
         "custom objects require Enterprise). Each skill checks your portal's tier and tells you if a "
         "feature isn't available."),

        ("Do I need a paid Claude subscription?",
         "No. The MCP server works with the free Claude Desktop app. You do not need a Pro, Max, Team, or "
         "Enterprise Anthropic subscription."),

        ("Is my data safe?",
         "Yes. The MCP server runs locally on your computer. Your HubSpot credentials are stored in a .env file "
         "on your machine (never uploaded to GitHub). Data flows directly between your computer and HubSpot's API "
         "&mdash; no third-party servers are involved."),

        ("Can I use this with other AI assistants besides Claude?",
         "Yes. The MCP protocol is an open standard. Any AI assistant that supports MCP can connect to this server. "
         "This includes tools like Cursor, Windsurf, and other MCP-compatible clients."),

        ("What if something goes wrong?",
         "Every skill returns rollback context &mdash; the exact API endpoint and method you'd need to undo the change. "
         "Use dryRun mode first to preview changes before committing. The platform also includes audit logging so you "
         "can trace exactly what was done and when."),

        ("Can I add my own custom skills?",
         "Yes. The platform uses a BaseSkill abstract class pattern. Create a new TypeScript file in the appropriate "
         "hub folder, extend BaseSkill, define your Zod schemas for input/output, and implement the execute method. "
         "The auto-discovery registry will pick it up automatically."),

        ("How is this different from HubSpot's built-in AI features?",
         "HubSpot's built-in AI (like ChatSpot or Breeze) operates within HubSpot's interface and is limited to "
         "features HubSpot has implemented. This platform runs outside HubSpot, giving you full programmatic control "
         "with custom logic, cross-object analysis, and strategy-level insights that HubSpot's built-in AI doesn't offer."),
    ]

    for q, a in faqs:
        story.append(Paragraph(f"<b>Q: {q}</b>", styles['SubSection']))
        story.append(Paragraph(a, styles['BodyText2']))
        story.append(Spacer(1, 4))

    story.append(Spacer(1, 20))
    story.append(HRFlowable(width="100%", thickness=1, color=ORANGE))
    story.append(Spacer(1, 12))
    story.append(Paragraph(
        "For questions, issues, or contributions, visit the GitHub repository:<br/>"
        "<font color='#FF7A59'>github.com/mehtadave/hubspot-mcp-platform</font>",
        ParagraphStyle('Footer', parent=styles['BodyText2'], alignment=TA_CENTER, fontSize=11)
    ))

    # Build
    doc.build(story, onFirstPage=add_header_footer, onLaterPages=add_header_footer)
    print(f"PDF generated: {output_path}")


if __name__ == "__main__":
    build_pdf()
