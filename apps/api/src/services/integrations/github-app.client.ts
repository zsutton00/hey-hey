import { Injectable } from '@nestjs/common';
import * as crypto from 'node:crypto';
import {
  gitHubAppClientCredentials,
  requireGitHubSetting,
} from './github-oauth.service';

const API_URL = 'https://api.github.com';
const PAGE_SIZE = 100;

export type GitHubTokenPermissions = Record<string, 'read'>;

export interface GitHubAccount {
  login: string;
  type: string;
}

export interface GitHubAppInstallation {
  id: number;
  app_id: number;
  account: GitHubAccount;
  suspended_at: string | null;
}

export interface GitHubAppRepository {
  id: number;
  name: string;
  full_name: string;
  default_branch: string;
  html_url: string;
  owner: { login: string };
}

export interface GitHubInstallationToken {
  token: string;
}

interface GitHubInstallationRequest {
  account: { login: string };
  requester: { id: number };
}

/** GitHub refused a call. Carries only the operation and status, never the response body. */
export class GitHubApiError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number,
  ) {
    super(`GitHub ${operation} failed with status ${status}`);
    this.name = 'GitHubApiError';
  }
}

/**
 * The GitHub calls the app registration needs. The private key and client secret are read here,
 * on the server, and never leave it.
 */
@Injectable()
export class GitHubAppClient {
  authorizeUrl(state: string, redirectUri: string): string {
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', gitHubAppClientCredentials().clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    return url.toString();
  }

  installUrl(state: string): string {
    const slug = requireGitHubSetting('GITHUB_APP_SLUG');
    const url = new URL(`https://github.com/apps/${slug}/installations/new`);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async getUser(userToken: string): Promise<{ id: number; login: string }> {
    return this.request('read user', '/user', userToken);
  }

  /** Installations of this app that the user can access. */
  async listUserInstallations(
    userToken: string,
  ): Promise<GitHubAppInstallation[]> {
    const appId = requireGitHubSetting('GITHUB_APP_ID');
    const installations = await this.paginate<GitHubAppInstallation>(
      'list user installations',
      '/user/installations',
      userToken,
      'installations',
    );
    return installations.filter(
      (installation) => String(installation.app_id) === appId,
    );
  }

  /** Repositories the user can access through one installation. */
  async listUserInstallationRepositories(
    userToken: string,
    installationId: number,
  ): Promise<GitHubAppRepository[]> {
    return this.paginate(
      'list user installation repositories',
      `/user/installations/${installationId}/repositories`,
      userToken,
      'repositories',
    );
  }

  /** Every repository an installation token reaches. */
  async listTokenRepositories(
    installationToken: string,
  ): Promise<GitHubAppRepository[]> {
    return this.paginate(
      'list installation repositories',
      '/installation/repositories',
      installationToken,
      'repositories',
    );
  }

  async getInstallation(
    installationId: number,
  ): Promise<GitHubAppInstallation> {
    return this.request(
      'read installation',
      `/app/installations/${installationId}`,
      this.appJwt(),
    );
  }

  /** The account a user most recently asked an owner to install the app on. */
  async findRequestedAccount(userId: number): Promise<string | undefined> {
    // Lists every customer's outstanding request, so the user's can be on any page.
    const requests = await this.paginate<GitHubInstallationRequest>(
      'list installation requests',
      '/app/installation-requests',
      this.appJwt(),
    );
    return requests.filter((request) => request.requester.id === userId).at(-1)
      ?.account.login;
  }

  async createInstallationToken(
    installationId: number,
    permissions: GitHubTokenPermissions,
    repositoryIds?: number[],
  ): Promise<GitHubInstallationToken> {
    return this.request(
      'create installation token',
      `/app/installations/${installationId}/access_tokens`,
      this.appJwt(),
      {
        method: 'POST',
        body: { permissions, repository_ids: repositoryIds },
      },
    );
  }

  private appJwt(): string {
    const appId = requireGitHubSetting('GITHUB_APP_ID');
    // Environment files commonly carry the PEM on one line with literal "\n".
    const privateKey = requireGitHubSetting('GITHUB_APP_PRIVATE_KEY').replace(
      /\\n/g,
      '\n',
    );
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    // Backdated to tolerate clock drift; GitHub allows at most ten minutes.
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iat: now - 60,
      exp: now + 9 * 60,
      iss: appId,
    })}`;
    const signature = crypto
      .sign('RSA-SHA256', Buffer.from(unsigned), privateKey)
      .toString('base64url');
    return `${unsigned}.${signature}`;
  }

  private async paginate<T>(
    operation: string,
    path: string,
    token: string,
    /** Where the response holds the items; omitted when the response is the list. */
    field?: string,
  ): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page += 1) {
      const body = await this.request<T[] | Record<string, T[]>>(
        operation,
        `${path}?per_page=${PAGE_SIZE}&page=${page}`,
        token,
      );
      const batch = Array.isArray(body) ? body : (body[field!] ?? []);
      items.push(...batch);
      if (batch.length < PAGE_SIZE) {
        return items;
      }
    }
  }

  private async request<T>(
    operation: string,
    path: string,
    token: string,
    options: { method?: string; body?: object } = {},
  ): Promise<T> {
    const response = await fetch(`${API_URL}${path}`, {
      method: options.method ?? 'GET',
      headers: this.headers(`Bearer ${token}`),
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    if (!response.ok) {
      throw new GitHubApiError(operation, response.status);
    }
    return (await response.json()) as T;
  }

  private headers(authorization: string): Record<string, string> {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: authorization,
      'User-Agent': 'HeyHey-GitHub-App',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }
}
