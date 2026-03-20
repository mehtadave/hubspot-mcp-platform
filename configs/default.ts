export const defaultConfig = {
  server: {
    port: parseInt(process.env.MCP_SERVER_PORT || '3000'),
    transport: (process.env.MCP_TRANSPORT || 'stdio') as 'stdio' | 'sse',
    logLevel: (process.env.MCP_LOG_LEVEL || 'info') as 'debug' | 'info' | 'warn' | 'error',
  },
  hubspot: {
    clientId: process.env.HUBSPOT_CLIENT_ID || '',
    clientSecret: process.env.HUBSPOT_CLIENT_SECRET || '',
    redirectUri: process.env.HUBSPOT_REDIRECT_URI || 'http://localhost:3000/oauth/callback',
    refreshToken: process.env.HUBSPOT_REFRESH_TOKEN || '',
    portalId: process.env.HUBSPOT_PORTAL_ID || '',
  },
  security: {
    encryptionKey: process.env.ENCRYPTION_KEY || '',
    rbacEnabled: process.env.RBAC_ENABLED !== 'false',
    defaultRole: (process.env.RBAC_DEFAULT_ROLE || 'viewer') as 'viewer' | 'operator' | 'admin',
  },
  audit: {
    logPath: process.env.AUDIT_LOG_PATH || './logs/audit.jsonl',
    hashChain: process.env.AUDIT_HASH_CHAIN !== 'false',
  },
  hitl: {
    enabled: process.env.HITL_ENABLED !== 'false',
    timeoutSeconds: parseInt(process.env.HITL_TIMEOUT_SECONDS || '300'),
    escalationEmail: process.env.HITL_ESCALATION_EMAIL || '',
  },
  rateLimit: {
    perSecond: parseInt(process.env.RATE_LIMIT_PER_SECOND || '10'),
    dailyMax: parseInt(process.env.RATE_LIMIT_DAILY_MAX || '250000'),
  },
  slack: {
    enabled: process.env.SLACK_ENABLED === 'true',
    botToken: process.env.SLACK_BOT_TOKEN || '',
    signingSecret: process.env.SLACK_SIGNING_SECRET || '',
    appToken: process.env.SLACK_APP_TOKEN || '',
    socketMode: process.env.SLACK_SOCKET_MODE === 'true',
    approvalChannel: process.env.SLACK_APPROVAL_CHANNEL || '',
    roleMap: process.env.SLACK_ROLE_MAP || '',
  },
  vault: {
    provider: (process.env.VAULT_PROVIDER || 'none') as 'none' | 'hashicorp' | 'aws-secrets-manager',
    endpoint: process.env.VAULT_ENDPOINT || '',
    token: process.env.VAULT_TOKEN || '',
  },
};

export type AppConfig = typeof defaultConfig;
