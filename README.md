# HubSpot MCP Platform

Enterprise-grade MCP server that exposes **35 production-ready HubSpot skills** as AI agent tools. Built for teams that want to automate HubSpot with AI — safely.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-1.0-green.svg)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **New here? Not technical?** Start with the [**Getting Started Guide**](GETTING_STARTED.md) — it walks you through everything step by step, no coding experience needed.

## What Is This?

This is a **custom MCP server** that connects AI agents (like Claude, VS Code Copilot, or any MCP-compatible tool) to **your HubSpot portal**. It is not made by HubSpot — it uses HubSpot's official API client (`@hubspot/api-client`) under the hood, but all the skill logic, validation, security, and best-practice enforcement is built here.

```
┌──────────────────┐
│    AI Agent       │  Claude Desktop, VS Code, Slack, custom agents
│  (MCP Client)     │
└────────┬─────────┘
         │  MCP Protocol (stdio or SSE)
         │
┌────────▼──────────────────────────────────────┐
│        THIS PROJECT                            │
│  ┌──────────────────────────────────────────┐ │
│  │  MCP Server  →  35 Skills  →  Security   │ │
│  │  (registry)     (your logic)  (RBAC,     │ │
│  │                               audit,     │ │
│  │                               approval)  │ │
│  └──────────────────────────────────────────┘ │
└────────┬──────────────────────────────────────┘
         │  Uses @hubspot/api-client (official SDK)
         │
┌────────▼─────────┐
│   HubSpot API     │  Reads/writes YOUR HubSpot portal data
│  (HubSpot's       │  using YOUR API credentials
│   servers)         │
└──────────────────┘
```

**You provide the credentials, this project provides the brains.** Each skill includes dryRun mode, pre-flight validation, compliance checks, best-practice enforcement, and rollback information — like having a senior HubSpot admin reviewing every action before it happens.

## How It Works for Users

1. **You have a HubSpot account** (Free, Starter, Pro, or Enterprise)
2. **You create a Private App** in your HubSpot portal to get API credentials
3. **You clone this repo** and configure it with your credentials
4. **You connect it to your AI agent** (Claude Desktop, VS Code, etc.)
5. **The AI agent can now use all 35 skills** against your HubSpot data

Your data never leaves your control — the server runs on your machine and calls HubSpot's API directly with your credentials.

## Quick Start

### Prerequisites

- **Node.js 18+** (recommended: 20 LTS)
- **A HubSpot account** (any tier — some skills require Pro/Enterprise features)
- **An AI agent that supports MCP** (Claude Desktop, VS Code with Copilot, etc.)

### Step 1: Clone and Install

```bash
git clone https://github.com/mehtadave/hubspot-mcp-platform.git
cd hubspot-mcp-platform
npm install
```

### Step 2: Create a HubSpot Private App

1. Go to your HubSpot portal → **Settings** → **Integrations** → **Private Apps**
2. Click **Create a private app**
3. Give it a name (e.g., "MCP Platform")
4. Under **Scopes**, enable the scopes you need:
   - **CRM**: `crm.objects.contacts.read`, `crm.objects.contacts.write`, `crm.objects.companies.read`, `crm.objects.companies.write`, `crm.objects.deals.read`, `crm.objects.deals.write`
   - **Marketing**: `content`, `forms`, `automation`
   - **Sales**: `sales-email-read`, `e-commerce`
   - **CMS**: `cms.pages.landing_pages.read`, `cms.pages.landing_pages.write`
   - (Add more scopes as needed for the skills you want to use)
5. Click **Create app** → copy the **Access Token**

### Step 3: Configure Credentials

```bash
cp .env.example .env
```

Edit `.env` with your credentials:

```bash
HUBSPOT_CLIENT_ID=your-private-app-client-id
HUBSPOT_CLIENT_SECRET=your-private-app-client-secret
HUBSPOT_REFRESH_TOKEN=your-access-token
HUBSPOT_PORTAL_ID=your-portal-id

# Generate an encryption key:
# node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
ENCRYPTION_KEY=your-64-char-hex-key
```

### Step 4: Connect to Claude Desktop

Add to your `claude_desktop_config.json` (find it via Claude Desktop → Settings → Developer):

```json
{
  "mcpServers": {
    "hubspot": {
      "command": "npx",
      "args": ["tsx", "mcp-server/index.ts"],
      "cwd": "/path/to/hubspot-mcp-platform",
      "env": {
        "HUBSPOT_CLIENT_ID": "your-client-id",
        "HUBSPOT_CLIENT_SECRET": "your-client-secret",
        "HUBSPOT_REFRESH_TOKEN": "your-access-token"
      }
    }
  }
}
```

### Step 5: Start Using

Restart Claude Desktop. You can now ask Claude things like:
- *"Create a contact for jane@acme.com"*
- *"Run a portal health audit"*
- *"Build a cold email cadence for our Q2 outreach"*
- *"Find our ideal customer profile from closed-won deals"*
- *"Check for duplicate contacts and data quality issues"*

### Alternative: Run Standalone

```bash
npm run dev        # Start MCP server (stdio mode)
npm run approve    # Start CLI approval interface (separate terminal)
```

## Available Skills

### CRM Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_contact` | Create a new contact | No |
| `update_contact` | Update contact properties | No |
| `search_contacts` | Search contacts by query | No |
| `create_company` | Create a new company | No |
| `create_deal` | Create a new deal | No |
| `associate_objects` | Link two CRM objects | No |
| `custom_fields_objects` | Create custom properties, objects, and property groups | **Yes** |

### Marketing Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_email_campaign` | Create an email campaign | **Yes** |
| `enroll_in_workflow` | Enroll contact in workflow | **Yes** |
| `create_form` | Create a marketing form | No |
| `get_campaign_analytics` | Get campaign stats | No |
| `intent_website_visitors` | Analyze visitor behavior and detect high-intent prospects | No |
| `email_template_creator` | Create professional email templates with personalization | **Yes** |

### Sales Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_pipeline` | Create a deal pipeline | **Yes** |
| `move_deal_stage` | Move deal to new stage | No |
| `get_forecast` | Get pipeline forecast | No |
| `create_sequence` | Create a sales sequence | **Yes** |
| `cold_email_cadence` | Build multi-step cold email cadences with A/B tests and tasks | **Yes** |

### Service Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_ticket` | Create a support ticket | No |
| `update_ticket` | Update ticket properties | No |
| `search_knowledge_base` | Search KB articles | No |
| `create_chatflow` | Create a chatbot flow | **Yes** |

### CMS Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_page` | Create a website page | **Yes** |
| `update_page` | Update page content | **Yes** |
| `deploy_theme` | Deploy a CMS theme | **Yes** |
| `create_blog_post` | Create a blog post | **Yes** |
| `custom_page_layout` | Build custom page layouts with sections, modules, and styling | **Yes** |

### Operations Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_webhook` | Create webhook subscription | **Yes** |
| `sync_data` | Batch upsert CRM records | No |
| `create_automation` | Create automation rule | **Yes** |
| `manage_data_quality` | Run data quality checks | No |
| `workflow_builder` | Build complete automation workflows with triggers and branching | **Yes** |
| `dedup_data_quality` | Duplicate detection and bad data identifier (read-only, no deletes) | No |
| `report_dashboard_builder` | Create custom reports and dashboards with any fields and charts | **Yes** |

### Strategy Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `gtm_strategy` | Generate Go-To-Market strategy from CRM data and target market | No |
| `icp_finder` | Discover Ideal Customer Profile and calculate TAM/SAM/SOM | No |
| `portal_health_audit` | Full portal audit — org structure, sales performance, pipeline health, inbound leads, data quality, funnel drop-offs, owner workload, and fix-it recommendations | No |

## Slack Integration

Invoke skills and manage approvals directly from Slack:

```
/hubspot create_contact {"email": "jane@acme.com", "firstName": "Jane"}
/hubspot-list
/hubspot-pending
```

Approval requests appear as interactive messages with Approve/Reject buttons. See [docs/slack-setup.md](docs/slack-setup.md).

## Security

- **OAuth 2.0** with automatic token refresh
- **RBAC** — Three roles (viewer, operator, admin) with scoped permissions
- **Audit logging** — Hash-chained, tamper-resistant JSONL logs with PII masking
- **Encryption** — AES-256-GCM for secrets at rest
- **Rate limiting** — Token bucket with exponential backoff
- **Vault support** — HashiCorp Vault and AWS Secrets Manager integration

See [docs/security.md](docs/security.md).

## Human-in-the-Loop

All destructive or high-impact actions require human approval:
- **CLI** — `npm run approve` for terminal-based review
- **Slack** — Interactive buttons in a designated approval channel
- **Timeout** — Unapproved actions expire after 5 minutes (configurable)
- **Override** — Explicit bypass with mandatory justification logging

See [docs/human-in-loop.md](docs/human-in-loop.md).

## Configuration

Key environment variables (see `.env.example` for full list):

| Variable | Description |
|----------|-------------|
| `HUBSPOT_CLIENT_ID` | OAuth app client ID |
| `HUBSPOT_CLIENT_SECRET` | OAuth app client secret |
| `HUBSPOT_REFRESH_TOKEN` | OAuth refresh token |
| `MCP_TRANSPORT` | `stdio` (IDE) or `sse` (web) |
| `RBAC_DEFAULT_ROLE` | Default role for new users |
| `SLACK_ENABLED` | Enable Slack integration |
| `HITL_ENABLED` | Enable human-in-the-loop |

## Development

### Adding a New Skill

1. Create a file in the appropriate `skills/<hub>/` directory
2. Extend `BaseSkill` with input/output Zod schemas
3. Implement the `execute` method
4. Export from the hub's `index.ts` barrel file
5. The registry auto-discovers it on next server start

### Running Tests

```bash
npm test              # Run all tests
npm run test:watch    # Watch mode
```

### Docker

```bash
docker-compose up -d   # Start server + Redis
docker-compose logs -f # Follow logs
```

## Project Structure

```
hubspot-mcp-platform/
├── mcp-server/          # MCP server core (entry, auth, transport, registry)
├── skills/              # Modular HubSpot skills by Hub
│   ├── crm/
│   ├── marketing/
│   ├── sales/
│   ├── service/
│   ├── cms/
│   ├── operations/
│   └── strategy/
├── security/            # RBAC, encryption, PII masking, secrets
├── integrations/slack/  # Slack bot (commands, approvals, formatters)
├── human-in-loop/       # Approval queue, CLI, policies, override
├── audit/               # Hash-chained audit logger
├── configs/             # Environment-specific configs
├── tests/               # Unit, integration, security, approval tests
├── docs/                # Full documentation
└── examples/            # Working usage examples
```

## Frequently Asked Questions

**Is this an official HubSpot product?**
No. This is a community-built open-source project. It uses HubSpot's official API client library (`@hubspot/api-client`) to interact with HubSpot's API, but the MCP server, all 35 skills, and the security layer are independently built.

**Does my data go through a third party?**
No. The server runs on your machine. It connects directly to HubSpot's API using your credentials. No data passes through any intermediary.

**What HubSpot plan do I need?**
Most CRM, Sales, and read-only skills work with **Free** or **Starter** plans. Skills that use workflows, sequences, custom objects, or advanced CMS features require **Pro** or **Enterprise**. Each skill checks your portal tier and tells you if a feature isn't available.

**Can I add my own skills?**
Yes. Create a file in `skills/<hub>/`, extend `BaseSkill`, export from the barrel file, and restart. The registry auto-discovers it. See the [technical docs](docs/HubSpot_MCP_Platform_Technical_Documentation.pdf) for a full guide.

**What does "requires approval" mean?**
Skills that create, modify, or delete data in your portal are gated by the human-in-the-loop system. The AI proposes the action, but a human must approve it before it executes. This can be done via CLI or Slack.

## License

MIT — Use it however you want. See [LICENSE](LICENSE) for details.
