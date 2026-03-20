# Setup Guide

## Prerequisites

- **Node.js 20+** — [Download](https://nodejs.org/)
- **HubSpot Developer Account** — [Sign up](https://developers.hubspot.com/)
- **HubSpot OAuth App** — Created in your developer account

## Installation

### Option 1: One-Command Setup

```bash
git clone https://github.com/your-org/hubspot-mcp-platform.git
cd hubspot-mcp-platform
npm run setup
```

This runs `scripts/setup.sh` which installs dependencies, creates `.env`, checks for HubSpot CLI, and validates TypeScript.

### Option 2: Manual Setup

```bash
npm install
cp .env.example .env
```

### Option 3: Docker

```bash
docker-compose up -d
```

## HubSpot OAuth App Setup

1. Go to [HubSpot Developer Portal](https://developers.hubspot.com/)
2. Create an app → **Auth** tab
3. Set redirect URL: `http://localhost:3000/oauth/callback`
4. Select required scopes based on which Hubs you need
5. Copy **Client ID** and **Client Secret** to `.env`
6. Complete the OAuth flow to get your refresh token

### Required Scopes by Hub

- **CRM**: `crm.objects.contacts.read`, `crm.objects.contacts.write`, `crm.objects.companies.read`, `crm.objects.companies.write`, `crm.objects.deals.read`, `crm.objects.deals.write`
- **Marketing**: `content`, `automation`, `forms`
- **Sales**: `crm.objects.deals.read`, `crm.objects.deals.write`, `automation`
- **Service**: `tickets`, `content`, `automation`
- **CMS**: `content`, `cms.domains.read`
- **Operations**: `automation`, `oauth`

## HubSpot CLI (Optional)

```bash
npm install -g @hubspot/cli
hs init
```

The CLI is useful for local development and theme deployment but not required for the MCP server.

## Verify Installation

```bash
npm run dev
```

You should see:

```
[server] HubSpot MCP Platform ready — 24 tools available
  • create_contact
  • update_contact
  ...
```

## Connecting to Claude

Add to your Claude MCP config (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "hubspot": {
      "command": "npx",
      "args": ["tsx", "mcp-server/index.ts"],
      "cwd": "/path/to/hubspot-mcp-platform"
    }
  }
}
```

## Slack Integration

See [slack-setup.md](slack-setup.md) for Slack bot configuration.
