# Security Model

## SOC 2 Alignment

This platform aligns with three SOC 2 Trust Service Criteria:

- **Security** — RBAC, encryption, secrets management, input validation
- **Availability** — Rate limiting, circuit breaking, retry with backoff
- **Confidentiality** — PII masking, encrypted storage, scoped access

## RBAC (Role-Based Access Control)

Three roles with additive permissions:

| Role | Read | Write | Delete/Publish/Send |
|------|------|-------|---------------------|
| Viewer | ✅ | ❌ | ❌ |
| Operator | ✅ | ✅ | ❌ |
| Admin | ✅ | ✅ | ✅ |

Set the default role with `RBAC_DEFAULT_ROLE`. Map Slack users to roles with `SLACK_ROLE_MAP`.

## Encryption

- AES-256-GCM for sensitive data at rest (tokens, cached credentials)
- Unique IV per encryption operation (prevents pattern analysis)
- Generate key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## PII Masking

Before writing to audit logs, the PII masker automatically detects and redacts: email addresses, phone numbers, SSNs, credit card numbers, and IP addresses.

## Audit Logging

Every skill execution produces a JSONL audit entry with: user, timestamp, action, target, masked input, and result. Entries are hash-chained (each entry includes the hash of the previous entry) to detect tampering.

## Secrets Management

Secrets are loaded via a fallback chain: Vault → Environment Variables → Fail. The system never falls back to defaults for credentials.

## Rate Limiting

Token bucket algorithm with configurable per-second and daily limits. When HubSpot returns 429, the server parses `Retry-After`, waits with exponential backoff + jitter, and retries up to 5 times.
