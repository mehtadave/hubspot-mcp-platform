# HubSpot MCP Platform

Enterprise-grade MCP server that exposes HubSpot capabilities as structured tools for AI agents.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-1.0-green.svg)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## Overview

This platform enables AI agents (Claude, VS Code Copilot, custom systems) to interact with HubSpot through the Model Context Protocol. It provides **24 production-ready skills** across all six HubSpot Hubs, with enterprise security, human-in-the-loop approvals, and full audit logging.

```
AI Agent ──► MCP Server ──► Skills ──► HubSpot API
                │                         │
                ├── RBAC ─────────────────┘
                ├── Audit Logging
                ├── Rate Limiting
                └── Approval Queue ──► Slack / CLI
```

## Quick Start

```bash
# 1. Clone and install
git clone https://github.com/your-org/hubspot-mcp-platform.git
cd hubspot-mcp-platform
npm run setup

# 2. Configure credentials
#    Edit .env with your HubSpot OAuth credentials

# 3. Start the server
npm run dev

# 4. (Optional) Start the approval CLI
npm run approve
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

### Marketing Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_email_campaign` | Create an email campaign | **Yes** |
| `enroll_in_workflow` | Enroll contact in workflow | **Yes** |
| `create_form` | Create a marketing form | No |
| `get_campaign_analytics` | Get campaign stats | No |

### Sales Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_pipeline` | Create a deal pipeline | **Yes** |
| `move_deal_stage` | Move deal to new stage | No |
| `get_forecast` | Get pipeline forecast | No |
| `create_sequence` | Create a sales sequence | **Yes** |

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

### Operations Hub
| Skill | Description | Approval |
|-------|-------------|----------|
| `create_webhook` | Create webhook subscription | **Yes** |
| `sync_data` | Batch upsert CRM records | No |
| `create_automation` | Create automation rule | **Yes** |
| `manage_data_quality` | Run data quality checks | No |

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
│   └── operations/
├── security/            # RBAC, encryption, PII masking, secrets
├── integrations/slack/  # Slack bot (commands, approvals, formatters)
├── human-in-loop/       # Approval queue, CLI, policies, override
├── audit/               # Hash-chained audit logger
├── configs/             # Environment-specific configs
├── tests/               # Unit, integration, security, approval tests
├── docs/                # Full documentation
└── examples/            # Working usage examples
```

## License

MIT
