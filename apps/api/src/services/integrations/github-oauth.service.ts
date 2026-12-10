import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';

export interface GitHubOAuthTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  refreshTokenExpiresIn?: number;
  scope?: string;
  tokenType?: string;
}

export interface GitHubOAuthStatePayload {
  integrationId: string;
  organizationId: string;
  projectId: string;
  nonce: string;
  issuedAt: number;
}

const OAUTH_ERROR_IDENTIFIER = /^[a-z_]{1,64}$/;

/** GitHub refused a token refresh. The message is GitHub's text; the other fields are safe to log. */
export class GitHubTokenRefreshRejectedError extends Error {
  readonly oauthError?: string;

  constructor(
    message: string,
    readonly status: number,
    oauthError?: string,
  ) {
    super(message);
    this.name = 'GitHubTokenRefreshRejectedError';
    this.oauthError =
      oauthError && OAUTH_ERROR_IDENTIFIER.test(oauthError)
        ? oauthError
        : undefined;
  }
}

export type GitHubSetting =
  | 'GITHUB_CLIENT_ID'
  | 'GITHUB_CLIENT_SECRET'
  | 'GITHUB_APP_ID'
  | 'GITHUB_APP_PRIVATE_KEY'
  | 'GITHUB_APP_CLIENT_ID'
  | 'GITHUB_APP_CLIENT_SECRET'
  | 'GITHUB_APP_SLUG'
  | 'API_BASE_URL'
  | 'APP_BASE_URL';

export class GitHubTokenRevocationError extends Error {
  constructor(readonly status: number) {
    super(`GitHub token revocation failed with status ${status}`);
    this.name = 'GitHubTokenRevocationError';
  }
}

/** Client credentials of one GitHub app registration. */
export interface GitHubClientCredentials {
  clientId: string;
  clientSecret: string;
}

export function requireGitHubSetting(setting: GitHubSetting): string {
  const value = process.env[setting];
  if (!value) {
    throw new GitHubOAuthSettingMissingError(setting);
  }
  return value;
}

/** The registration of the GitHub App, as opposed to the legacy OAuth App. */
export function gitHubAppClientCredentials(): GitHubClientCredentials {
  return {
    clientId: requireGitHubSetting('GITHUB_APP_CLIENT_ID'),
    clientSecret: requireGitHubSetting('GITHUB_APP_CLIENT_SECRET'),
  };
}

/** This deployment has not set a value GitHub integration needs. */
export class GitHubOAuthSettingMissingError extends Error {
  constructor(readonly setting: GitHubSetting) {
    super(`${setting} is required`);
    this.name = 'GitHubOAuthSettingMissingError';
  }
}

@Injectable()
export class GitHubOAuthService {
  private readonly authorizeUrl = 'https://github.com/login/oauth/authorize';
  private readonly tokenUrl = 'https://github.com/login/oauth/access_token';
  private readonly stateTtlMs = 10 * 60 * 1000;

  buildAuthorizeUrl(params: {
    state: string;
    redirectUri: string;
    scope: string;
  }): string {
    const clientId = this.getClientId();
    const url = new URL(this.authorizeUrl);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('scope', params.scope);
    url.searchParams.set('state', params.state);
    return url.toString();
  }

  buildState(payload: Omit<GitHubOAuthStatePayload, 'nonce' | 'issuedAt'>): {
    state: string;
    nonce: string;
  } {
    const nonce = crypto.randomBytes(16).toString('hex');
    const fullPayload: GitHubOAuthStatePayload = {
      ...payload,
      nonce,
      issuedAt: Date.now(),
    };
    const encodedPayload = Buffer.from(JSON.stringify(fullPayload)).toString(
      'base64url',
    );
    const signature = this.signState(encodedPayload);
    return {
      state: `${encodedPayload}.${signature}`,
      nonce,
    };
  }

  parseState(state: string): GitHubOAuthStatePayload {
    const [encodedPayload, signature] = state.split('.');
    if (!encodedPayload || !signature) {
      throw new Error('Invalid OAuth state format');
    }

    const expectedSignature = this.signState(encodedPayload);
    const signatureBuffer = Buffer.from(signature, 'base64url');
    const expectedBuffer = Buffer.from(expectedSignature, 'base64url');
    if (
      signatureBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
      throw new Error('Invalid OAuth state signature');
    }

    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as GitHubOAuthStatePayload;

    if (Date.now() - payload.issuedAt > this.stateTtlMs) {
      throw new Error('OAuth state has expired');
    }

    return payload;
  }

  async exchangeCodeForToken(
    code: string,
    redirectUri: string,
    credentials: GitHubClientCredentials = this.oauthAppCredentials(),
  ): Promise<GitHubOAuthTokenResponse> {
    const response = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });

    const payload = (await response.json()) as
      | {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          refresh_token_expires_in?: number;
          scope?: string;
          token_type?: string;
          error?: string;
          error_description?: string;
        }
      | undefined;

    if (!response.ok || payload?.error || !payload?.access_token) {
      const message =
        payload?.error_description ||
        payload?.error ||
        `GitHub OAuth failed with status ${response.status}`;
      throw new Error(message);
    }

    return {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      expiresIn: payload.expires_in,
      refreshTokenExpiresIn: payload.refresh_token_expires_in,
      scope: payload.scope,
      tokenType: payload.token_type,
    };
  }

  async refreshAccessToken(
    refreshToken: string,
    credentials: GitHubClientCredentials = this.oauthAppCredentials(),
  ): Promise<GitHubOAuthTokenResponse> {
    const response = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });

    const payload = (await response.json()) as
      | {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          refresh_token_expires_in?: number;
          scope?: string;
          token_type?: string;
          error?: string;
          error_description?: string;
        }
      | undefined;

    if (!response.ok || payload?.error || !payload?.access_token) {
      const message =
        payload?.error_description ||
        payload?.error ||
        `GitHub token refresh failed with status ${response.status}`;
      throw new GitHubTokenRefreshRejectedError(
        message,
        response.status,
        payload?.error,
      );
    }

    return {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      expiresIn: payload.expires_in,
      refreshTokenExpiresIn: payload.refresh_token_expires_in,
      scope: payload.scope,
      tokenType: payload.token_type,
    };
  }

  /** Revokes one user token and leaves the installation and other tokens in place. */
  async revokeUserToken(
    token: string,
    credentials: GitHubClientCredentials,
  ): Promise<void> {
    const basic = Buffer.from(
      `${credentials.clientId}:${credentials.clientSecret}`,
    ).toString('base64');
    const response = await fetch(
      `https://api.github.com/applications/${credentials.clientId}/token`,
      {
        method: 'DELETE',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Basic ${basic}`,
          'User-Agent': 'HeyHey-GitHub-App',
        },
        body: JSON.stringify({ access_token: token }),
      },
    );
    if (!response.ok) {
      throw new GitHubTokenRevocationError(response.status);
    }
  }

  private signState(encodedPayload: string): string {
    return crypto
      .createHmac('sha256', this.getClientSecret())
      .update(encodedPayload)
      .digest('base64url');
  }

  private oauthAppCredentials(): GitHubClientCredentials {
    return {
      clientId: this.getClientId(),
      clientSecret: this.getClientSecret(),
    };
  }

  private getClientId(): string {
    return requireGitHubSetting('GITHUB_CLIENT_ID');
  }

  private getClientSecret(): string {
    return requireGitHubSetting('GITHUB_CLIENT_SECRET');
  }
}
