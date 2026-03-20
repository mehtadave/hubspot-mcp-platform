# Slack Integration Setup

## Create a Slack App

1. Go to [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → From Scratch
2. Name it (e.g., "HubSpot MCP") and select your workspace

## Enable Socket Mode

1. Go to **Socket Mode** in the sidebar → Toggle on
2. Generate an App-Level Token with `connections:write` scope → copy the `xapp-` token

## Add Bot Token Scopes

Go to **OAuth & Permissions** → **Bot Token Scopes** and add:
- `chat:write`
- `commands`
- `app_mentions:read`
- `im:write`

## Create Slash Commands

Go to **Slash Commands** → **Create New Command** for each:

| Command | Description | Usage Hint |
|---------|-------------|------------|
| `/hubspot` | Execute a HubSpot skill | `<skill_name> <json_args>` |
| `/hubspot-list` | List available skills | |
| `/hubspot-pending` | Show pending approvals | |

## Enable Interactivity

Go to **Interactivity & Shortcuts** → Toggle on. This enables the Approve/Reject buttons.

## Subscribe to Events

Go to **Event Subscriptions** → Toggle on → **Subscribe to bot events**:
- `app_mention`

## Install to Workspace

Go to **Install App** → Install to Workspace → Copy the **Bot User OAuth Token** (`xoxb-`)

## Configure .env

```bash
SLACK_ENABLED=true
SLACK_BOT_TOKEN=xoxb-your-bot-token
SLACK_SIGNING_SECRET=your-signing-secret     # Found in Basic Information
SLACK_APP_TOKEN=xapp-your-app-token          # From Socket Mode setup
SLACK_SOCKET_MODE=true
SLACK_APPROVAL_CHANNEL=C0123456789           # Channel ID for approval notifications
SLACK_ROLE_MAP=U111:admin,U222:operator      # Map Slack user IDs to RBAC roles
```

## Usage

Once configured, restart the MCP server. You should see:

```
⚡ Slack bot is running
```

Then in Slack:
- `/hubspot create_contact {"email": "jane@acme.com", "firstName": "Jane"}`
- `/hubspot-list` to see all available skills
- `/hubspot-pending` to check pending approvals
- `@HubSpot MCP help` for a quick reference
