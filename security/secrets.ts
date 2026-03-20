export class SecretsManager {
  private cache: Map<string, string> = new Map();

  async getSecret(key: string): Promise<string> {
    if (this.cache.has(key)) return this.cache.get(key)!;

    // Try vault first
    const provider = process.env.VAULT_PROVIDER;
    if (provider && provider !== 'none') {
      const value = await this.fetchFromVault(key, provider);
      if (value) { this.cache.set(key, value); return value; }
    }

    // Fall back to env var
    const envValue = process.env[key];
    if (envValue) { this.cache.set(key, envValue); return envValue; }

    throw new Error(`Secret "${key}" not found in vault or environment. Cannot proceed.`);
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async fetchFromVault(key: string, provider: string): Promise<string | null> {
    try {
      switch (provider) {
        case 'hashicorp': return this.fetchHashiCorp(key);
        case 'aws-secrets-manager': return this.fetchAWS(key);
        default: return null;
      }
    } catch {
      console.warn(`[secrets] Vault fetch failed for "${key}", falling back to env.`);
      return null;
    }
  }

  private async fetchHashiCorp(key: string): Promise<string | null> {
    const endpoint = process.env.VAULT_ENDPOINT;
    const token = process.env.VAULT_TOKEN;
    if (!endpoint || !token) return null;

    const response = await fetch(`${endpoint}/v1/secret/data/${key}`, {
      headers: { 'X-Vault-Token': token },
    });
    if (!response.ok) return null;
    const data = await response.json() as { data?: { data?: Record<string, string> } };
    return data.data?.data?.value || null;
  }

  private async fetchAWS(key: string): Promise<string | null> {
    // AWS SDK integration point — requires @aws-sdk/client-secrets-manager
    // For now, return null to fall through to env vars
    console.warn(`[secrets] AWS Secrets Manager not yet implemented. Using env fallback for "${key}".`);
    return null;
  }
}

export const secrets = new SecretsManager();
