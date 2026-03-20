import { Client } from '@hubspot/api-client';
import pRetry from 'p-retry';
import { encrypt, decrypt } from '../security/encryption.js';
import { defaultConfig } from '../configs/default.js';

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export class HubSpotAuth {
  private tokenSet: TokenSet | null = null;
  private client: Client;

  constructor(private config = defaultConfig) {
    this.client = new Client();
  }

  /** Build the HubSpot OAuth consent URL for initial authorization. */
  getAuthorizationUrl(scopes: string[]): string {
    return (
      `https://app.hubspot.com/oauth/authorize` +
      `?client_id=${encodeURIComponent(this.config.hubspot.clientId)}` +
      `&redirect_uri=${encodeURIComponent(this.config.hubspot.redirectUri)}` +
      `&scope=${encodeURIComponent(scopes.join(' '))}` +
      `&response_type=code`
    );
  }

  /** Exchange an authorization code for access + refresh tokens. */
  async handleCallback(code: string): Promise<TokenSet> {
    const response = await this.client.oauth.tokensApi.create(
      'authorization_code',
      code,
      this.config.hubspot.redirectUri,
      this.config.hubspot.clientId,
      this.config.hubspot.clientSecret
    );

    this.tokenSet = {
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
      expiresAt: Date.now() + response.expiresIn * 1000,
    };

    return this.tokenSet;
  }

  /** Refresh the access token using the stored refresh token. Retries up to 3 times. */
  async refreshToken(): Promise<TokenSet> {
    const currentRefresh = this.tokenSet?.refreshToken || this.config.hubspot.refreshToken;
    if (!currentRefresh) {
      throw new Error('No refresh token available. Complete OAuth flow first.');
    }

    return pRetry(
      async () => {
        const response = await this.client.oauth.tokensApi.create(
          'refresh_token',
          undefined as unknown as string,
          this.config.hubspot.redirectUri,
          this.config.hubspot.clientId,
          this.config.hubspot.clientSecret,
          currentRefresh
        );

        this.tokenSet = {
          accessToken: response.accessToken,
          refreshToken: response.refreshToken,
          expiresAt: Date.now() + response.expiresIn * 1000,
        };

        return this.tokenSet;
      },
      {
        retries: 3,
        minTimeout: 1000,
        maxTimeout: 8000,
        factor: 2,
        onFailedAttempt: (error) => {
          console.warn(
            `Token refresh attempt ${error.attemptNumber} failed. ` +
            `${error.retriesLeft} retries left.`
          );
        },
      }
    );
  }

  /** Get a valid access token, refreshing automatically if expired. */
  async getAccessToken(): Promise<string> {
    // If we have no token set, try to refresh from env refresh token
    if (!this.tokenSet) {
      if (this.config.hubspot.refreshToken) {
        await this.refreshToken();
      } else {
        throw new Error('No tokens available. Complete OAuth flow or set HUBSPOT_REFRESH_TOKEN.');
      }
    }

    // Refresh if expired or within 60s of expiring
    if (this.tokenSet!.expiresAt - Date.now() < 60_000) {
      await this.refreshToken();
    }

    return this.tokenSet!.accessToken;
  }

  /** Return an authenticated HubSpot API client. */
  async getClient(): Promise<Client> {
    const accessToken = await this.getAccessToken();
    this.client.setAccessToken(accessToken);
    return this.client;
  }

  /** Check if we have valid credentials to work with. */
  async verify(): Promise<boolean> {
    try {
      await this.getAccessToken();
      return true;
    } catch {
      return false;
    }
  }
}
