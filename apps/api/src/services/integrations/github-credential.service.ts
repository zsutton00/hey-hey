import { Injectable, Logger } from '@nestjs/common';
import {
  GitHubIntegrationConfig,
  IntegrationConnectionStatus,
} from '@hey-hey/contracts/api/models';
import { describeSafeError } from '../../common/errors/safe-error-cause';
import {
  GitHubApiError,
  GitHubAppClient,
  GitHubTokenPermissions,
} from './github-app.client';
import { GitHubOAuthSettingMissingError } from './github-oauth.service';
import { IntegrationUnavailableException } from './integration-unavailable.exception';

const READ_PERMISSIONS: GitHubTokenPermissions = {
  metadata: 'read',
  contents: 'read',
  issues: 'read',
  pull_requests: 'read',
};

export interface GitHubConnectionHealth {
  connectionStatus: IntegrationConnectionStatus;
  message: string;
}

export function isGitHubAppConfig(
  config: unknown,
): config is GitHubIntegrationConfig {
  return (
    (config as GitHubIntegrationConfig | undefined)?.connectionKind ===
    'github_app'
  );
}

/**
 * The one place that turns a connection into a GitHub credential. A GitHub App connection reads
 * with a short-lived installation token limited to its own repositories.
 */
@Injectable()
export class GitHubCredentialService {
  private readonly logger = new Logger(GitHubCredentialService.name);

  constructor(private readonly app: GitHubAppClient) {}

  /**
   * Issues credentials for reads within a verified GitHub App connection.
   */
  async readToken(
    config: GitHubIntegrationConfig | undefined,
    permissions: GitHubTokenPermissions = READ_PERMISSIONS,
  ): Promise<string> {
    if (!isGitHubAppConfig(config)) {
      throw new IntegrationUnavailableException('github_app_required');
    }

    try {
      return await this.installationReadToken(config, permissions);
    } catch (error) {
      throw new IntegrationUnavailableException('token_refresh_failed', {
        ...describeSafeError(error),
        ...(error instanceof GitHubApiError
          ? { providerStatus: error.status }
          : {}),
        ...(error instanceof GitHubOAuthSettingMissingError
          ? { missingSetting: error.setting }
          : {}),
      });
    }
  }

  /** Whether a GitHub App connection can still reach what it was connected to. */
  async checkAppConnection(
    config: GitHubIntegrationConfig,
  ): Promise<GitHubConnectionHealth> {
    const { installationId, repositories = [] } = config;
    if (!installationId || repositories.length === 0) {
      return {
        connectionStatus: IntegrationConnectionStatus.Pending,
        message: 'Waiting for an organization owner to approve the GitHub App',
      };
    }

    try {
      const installation = await this.app.getInstallation(installationId);
      if (installation.suspended_at) {
        return {
          connectionStatus: IntegrationConnectionStatus.Disconnected,
          message: 'The GitHub App installation is suspended',
        };
      }

      const reachable = await this.reachableRepositoryIds(installationId);
      const lost = repositories.filter(({ id }) => !reachable.has(id));
      if (lost.length > 0) {
        const names = lost.map(({ fullName }) => fullName).join(', ');
        return {
          connectionStatus: IntegrationConnectionStatus.Error,
          message: `The GitHub App can no longer access: ${names}`,
        };
      }

      return {
        connectionStatus: IntegrationConnectionStatus.Connected,
        message: `Connected to GitHub as ${config.installationAccount?.login}`,
      };
    } catch (error) {
      this.logger.warn('GitHub App connection check failed', {
        installationId,
        ...describeSafeError(error),
        ...(error instanceof GitHubApiError
          ? { operation: error.operation, providerStatus: error.status }
          : {}),
      });
      if (error instanceof GitHubApiError && error.status === 404) {
        return {
          connectionStatus: IntegrationConnectionStatus.Disconnected,
          message: 'The GitHub App installation was removed',
        };
      }
      return {
        connectionStatus: IntegrationConnectionStatus.Error,
        message: 'GitHub could not be reached to check the connection',
      };
    }
  }

  private async installationReadToken(
    config: GitHubIntegrationConfig,
    permissions: GitHubTokenPermissions,
  ): Promise<string> {
    const { installationId, repositories = [] } = config;
    const repositoryIds = repositories.map(({ id }) => id);
    // An empty list would ask GitHub for every repository of the installation.
    if (!installationId || repositoryIds.length === 0) {
      throw new Error('GitHub App connection has no repositories yet');
    }

    try {
      return await this.mint(installationId, repositoryIds, permissions);
    } catch (error) {
      if (!(error instanceof GitHubApiError) || error.status !== 422) {
        throw error;
      }
      // GitHub refuses the whole request when any one repository was removed from the app.
      const reachable = await this.reachableRepositoryIds(installationId);
      const remaining = repositoryIds.filter((id) => reachable.has(id));
      if (remaining.length === 0) {
        throw error;
      }
      this.logger.warn('GitHub App lost access to some repositories', {
        installationId,
        lostRepositoryCount: repositoryIds.length - remaining.length,
      });
      return this.mint(installationId, remaining, permissions);
    }
  }

  private async mint(
    installationId: number,
    repositoryIds: number[],
    permissions: GitHubTokenPermissions,
  ): Promise<string> {
    const { token } = await this.app.createInstallationToken(
      installationId,
      permissions,
      repositoryIds,
    );
    return token;
  }

  private async reachableRepositoryIds(
    installationId: number,
  ): Promise<Set<number>> {
    const { token } = await this.app.createInstallationToken(installationId, {
      metadata: 'read',
    });
    const repositories = await this.app.listTokenRepositories(token);
    return new Set(repositories.map(({ id }) => id));
  }
}
