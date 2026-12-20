import { Injectable } from '@nestjs/common';

export interface GitHubOAuthTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  refreshTokenExpiresIn?: number;
  scope?: string;
  tokenType?: string;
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
  | 'GITHUB_APP_ID'
  | 'GITHUB_APP_PRIVATE_KEY'
  | 'GITHUB_APP_CLIENT_ID'
  | 'GITHUB_APP_CLIENT_SECRET'
  | 'GITHUB_APP_SLUG'
  | 'GITHUB_APP_WEBHOOK_SECRET'
  | 'API_BASE_URL'
  | 'APP_BASE_URL';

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

/** The registration of the environment’s GitHub App. */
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
  private readonly tokenUrl = 'https://github.com/login/oauth/access_token';
  async exchangeCodeForToken(
    code: string,
    redirectUri: string,
    credentials: GitHubClientCredentials,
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
    credentials: GitHubClientCredentials,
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
}
