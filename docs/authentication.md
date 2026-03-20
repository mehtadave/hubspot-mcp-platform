# Authentication Guide

## OAuth 2.0 Flow

The platform uses HubSpot's OAuth 2.0 for authentication. Tokens are managed automatically.

### Initial Setup

1. Create an app at `https://developers.hubspot.com/`
2. Copy Client ID and Client Secret to `.env`
3. Set `HUBSPOT_REDIRECT_URI=http://localhost:3000/oauth/callback`

### Getting Your Refresh Token

Start the server in SSE mode, then visit the authorization URL. The server will handle the callback and store tokens automatically.

Alternatively, use the HubSpot CLI:
```bash
hs auth
```

### Token Lifecycle

- Access tokens expire every **30 minutes**
- The server auto-refreshes tokens 60 seconds before expiry
- Refresh is retried up to 3 times with exponential backoff
- Tokens are never logged — only refresh events are audited
- If refresh fails after all retries, the server halts the request and returns an AUTH_EXPIRED error

### Security

- Tokens are encrypted at rest using AES-256-GCM (when `ENCRYPTION_KEY` is set)
- Secrets can be loaded from HashiCorp Vault or AWS Secrets Manager via `VAULT_PROVIDER`
- No credentials are ever stored in code or committed to version control
