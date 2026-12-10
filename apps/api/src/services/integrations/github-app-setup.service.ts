import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Integration, Prisma } from '@prisma/client';
import * as crypto from 'node:crypto';
import {
  GitHubAppSetupStartResponse,
  GitHubAppSetupState,
  GitHubIntegrationConfig,
  IntegrationConnectionStatus,
  IntegrationResponseDto,
  IntegrationState,
  IntegrationType,
} from '@hey-hey/contracts/api/models';
import { describeSafeError } from '../../common/errors/safe-error-cause';
import { RedisService } from '../../core/redis/redis.service';
import { PrismaService } from '../../prisma/prisma.service';
import { IntegrationId, OrganizationId, ProjectId, UserId } from '../../types';
import { ConfigEncryptionService } from '../config-encryption.service';
import {
  GitHubApiError,
  GitHubAppClient,
  GitHubAppInstallation,
} from './github-app.client';
import { isGitHubAppConfig } from './github-credential.service';
import {
  gitHubAppClientCredentials,
  GitHubOAuthService,
  GitHubOAuthSettingMissingError,
  GitHubOAuthTokenResponse,
  requireGitHubSetting,
} from './github-oauth.service';
import { IntegrationService } from './integration.service';

const ATTEMPT_TTL_MS = 10 * 60 * 1000;
/** GitHub issues one installation token for at most this many repositories. */
const MAX_REPOSITORIES = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Who started a Connect, and for which connection. */
interface SetupOwner {
  userId: string;
  organizationId: string;
  projectId: string;
  integrationId: string;
}

/** An attempt waiting for GitHub to send the browser back, keyed by its OAuth state. */
interface AwaitingGitHub extends SetupOwner {
  installOffered?: boolean;
  approvalRequested?: boolean;
}

/** An attempt GitHub has returned for, keyed by an ID only that browser was given. */
interface ReturnedAttempt extends SetupOwner {
  /** Encrypted token fields, as they are stored on a connection. */
  credentials: GitHubIntegrationConfig;
  githubUser: { id: number; login: string };
  installationId?: number;
  pending?: { organization?: string; knownInstallationIds: number[] };
}

export interface GitHubCallbackQuery {
  code?: string;
  state?: string;
  installation_id?: string;
  setup_action?: string;
  error?: string;
}

export interface SetupRequest {
  organizationId: OrganizationId;
  projectId: ProjectId;
  userId: UserId;
}

export function gitHubAppCallbackUrl(): string {
  return `${requireGitHubSetting('API_BASE_URL')}/api/v1/integrations/github/callback`;
}

function appPageUrl(projectId: string | undefined, setup: string): string {
  const base = requireGitHubSetting('APP_BASE_URL');
  if (!projectId) {
    return `${base}/?githubSetup=${setup}`;
  }
  return `${base}/projects/${projectId}?tab=settings&settingsSubTab=integrations&githubSetup=${setup}`;
}

function tokenFields(
  tokens: GitHubOAuthTokenResponse,
): GitHubIntegrationConfig {
  const expiresAt = (seconds?: number) =>
    seconds ? new Date(Date.now() + seconds * 1000).toISOString() : undefined;

  return {
    token: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    tokenExpiresAt: expiresAt(tokens.expiresIn),
    refreshTokenExpiresAt: expiresAt(tokens.refreshTokenExpiresIn),
  };
}

/** A connection that already reads from GitHub must survive a Connect that does not finish. */
function isUsable(config: GitHubIntegrationConfig): boolean {
  if (isGitHubAppConfig(config)) {
    return Boolean(config.repositories?.length);
  }
  return Boolean(config.token);
}

/**
 * Connects a project through the GitHub App.
 *
 * The public callback writes nothing to a project: it only swaps the one-use OAuth state for a
 * new attempt ID, given to the browser that came back. Every write happens on an authenticated
 * route that matches the attempt to the signed-in user and project.
 */
@Injectable()
export class GitHubAppSetupService {
  private readonly logger = new Logger(GitHubAppSetupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly encryption: ConfigEncryptionService,
    private readonly integrations: IntegrationService,
    private readonly oauth: GitHubOAuthService,
    private readonly app: GitHubAppClient,
  ) {}

  async start(
    request: SetupRequest,
    integrationId?: string,
  ): Promise<GitHubAppSetupStartResponse> {
    // Fail before creating a connection this deployment cannot finish.
    const redirectUri = gitHubAppCallbackUrl();
    requireGitHubSetting('APP_BASE_URL');
    gitHubAppClientCredentials();

    const integration = await this.findOrCreateIntegration(
      request,
      integrationId,
    );
    const state = await this.awaitGitHub({
      userId: request.userId,
      organizationId: request.organizationId,
      projectId: request.projectId,
      integrationId: integration.id,
    });

    return { url: this.app.authorizeUrl(state, redirectUri) };
  }

  /** Returns where to send the browser. Failures are logged here and never thrown. */
  async handleCallback(query: GitHubCallbackQuery): Promise<string> {
    const [statedProject] = query.state?.split('.') ?? [];
    const projectId = UUID.test(statedProject ?? '')
      ? statedProject
      : undefined;

    try {
      const attempt = query.state
        ? await this.take<AwaitingGitHub>(this.stateKey(query.state))
        : null;
      if (!attempt) {
        return this.rejectCallback(projectId, 'unknown_expired_or_used_state');
      }
      if (query.error) {
        return this.rejectCallback(projectId, 'github_returned_error', {
          providerError: /^[a-z_]{1,64}$/.test(query.error)
            ? query.error
            : undefined,
        });
      }

      const approvalRequested =
        attempt.approvalRequested || query.setup_action === 'request';
      if (!query.code) {
        if (query.setup_action !== 'request') {
          return this.rejectCallback(projectId, 'missing_code');
        }
        // A request can return without a code; authorize so the wait can be checked later.
        const state = await this.awaitGitHub({
          ...attempt,
          approvalRequested,
        });
        return this.app.authorizeUrl(state, gitHubAppCallbackUrl());
      }

      const tokens = await this.oauth.exchangeCodeForToken(
        query.code,
        gitHubAppCallbackUrl(),
        gitHubAppClientCredentials(),
      );
      const githubUser = await this.app.getUser(tokens.accessToken);
      const installations = await this.app.listUserInstallations(
        tokens.accessToken,
      );

      if (
        installations.length === 0 &&
        !approvalRequested &&
        !attempt.installOffered
      ) {
        const state = await this.awaitGitHub({
          ...attempt,
          installOffered: true,
        });
        return this.app.installUrl(state);
      }

      const waiting = approvalRequested || installations.length === 0;
      const attemptId = await this.saveReturnedAttempt({
        userId: attempt.userId,
        organizationId: attempt.organizationId,
        projectId: attempt.projectId,
        integrationId: attempt.integrationId,
        credentials: await this.encryptTokens(
          tokenFields(tokens),
          attempt.organizationId,
        ),
        githubUser: { id: githubUser.id, login: githubUser.login },
        installationId: Number(query.installation_id) || undefined,
        pending: waiting
          ? {
              organization: await this.requestedAccount(githubUser.id),
              knownInstallationIds: installations.map(({ id }) => id),
            }
          : undefined,
      });
      return appPageUrl(attempt.projectId, attemptId);
    } catch (error) {
      return this.rejectCallback(projectId, 'github_call_failed', {
        ...describeSafeError(error),
        ...this.providerDetails(error),
      });
    }
  }

  async getSetup(
    request: SetupRequest,
    attemptId: string,
    installationId?: number,
  ): Promise<GitHubAppSetupState> {
    const attempt = await this.ownedAttempt(request, attemptId);

    return this.callingGitHub(attempt, async () => {
      const token = await this.userToken(attempt);
      const installations = await this.app.listUserInstallations(token);
      const installUrl = this.app.installUrl(
        await this.awaitGitHub({
          userId: attempt.userId,
          organizationId: attempt.organizationId,
          projectId: attempt.projectId,
          integrationId: attempt.integrationId,
          installOffered: true,
        }),
      );

      let approved: GitHubAppInstallation | undefined;
      if (attempt.pending) {
        approved = this.approvedInstallation(installations, attempt.pending);
        // Before any write: another tab may have finished while GitHub answered.
        await this.updateAttempt(
          request,
          attemptId,
          approved
            ? { ...attempt, pending: undefined, installationId: approved.id }
            : attempt,
        );
        if (!approved) {
          await this.recordPending(attempt);
          return {
            status: 'pending_owner_approval',
            integrationId: attempt.integrationId,
            installUrl,
            pendingOrganization: attempt.pending.organization,
            installations: [],
            repositories: [],
          };
        }
      }

      const listed = new Set(installations.map(({ id }) => id));
      if (installationId !== undefined && !listed.has(installationId)) {
        throw this.refuse(
          attempt,
          'github_installation_not_authorized',
          'GitHub does not list that installation for you',
        );
      }
      const preferred = approved?.id ?? attempt.installationId;
      const selected =
        installationId ??
        (preferred && listed.has(preferred) ? preferred : installations[0]?.id);
      const repositories = selected
        ? await this.app.listUserInstallationRepositories(token, selected)
        : [];

      return {
        status: 'choose_repositories',
        integrationId: attempt.integrationId,
        installUrl,
        installations: installations.map(({ id, account }) => ({
          id,
          accountLogin: account.login,
          accountType: account.type,
        })),
        selectedInstallationId: selected,
        repositories: repositories.map((repository) => ({
          id: repository.id,
          fullName: repository.full_name,
        })),
      };
    });
  }

  /** The only place repositories are bound to a project through the GitHub App. */
  async complete(
    request: SetupRequest,
    attemptId: string,
    installationId: number,
    repositoryIds: number[],
  ): Promise<IntegrationResponseDto> {
    const attempt = await this.ownedAttempt(request, attemptId);
    if (!Array.isArray(repositoryIds) || repositoryIds.length === 0) {
      throw new BadRequestException('Choose at least one repository');
    }
    if (repositoryIds.length > MAX_REPOSITORIES) {
      this.logger.warn('github_setup_attempt_rejected', {
        organizationId: request.organizationId,
        projectId: request.projectId,
        integrationId: attempt.integrationId,
        reason: 'too_many_repositories',
        repositoryCount: repositoryIds.length,
      });
      throw new BadRequestException(
        `Choose at most ${MAX_REPOSITORIES} repositories`,
      );
    }

    return this.callingGitHub(attempt, async () => {
      const token = await this.userToken(attempt);
      const installation = (await this.app.listUserInstallations(token)).find(
        ({ id }) => id === installationId,
      );
      if (!installation) {
        throw this.refuse(
          attempt,
          'github_installation_not_authorized',
          'GitHub does not list that installation for you',
        );
      }

      const listed = await this.app.listUserInstallationRepositories(
        token,
        installationId,
      );
      const chosen = listed.filter(({ id }) => repositoryIds.includes(id));
      if (chosen.length !== new Set(repositoryIds).size) {
        throw this.refuse(
          attempt,
          'github_repository_not_authorized',
          'GitHub does not list one of those repositories for you',
        );
      }

      // Consumed atomically, so a replay or a second tab cannot bind again.
      if (!(await this.take(this.attemptKey(attemptId)))) {
        throw this.invalidAttempt(request, 'used');
      }

      const integration = await this.findIntegration(
        request,
        attempt.integrationId,
      );
      const stored = (await this.encryption.decryptConfig(
        integration.config as object,
        IntegrationType.Github,
        request.organizationId,
      )) as GitHubIntegrationConfig;
      const repositories = chosen.map((repository) => ({
        id: repository.id,
        fullName: repository.full_name,
        owner: repository.owner.login,
        defaultBranch: repository.default_branch,
        url: repository.html_url,
      }));
      const primary =
        repositories.find(
          ({ fullName }) => fullName === stored.primaryRepository?.fullName,
        ) ?? repositories[0]!;

      return this.integrations.writeGitHubConnection(
        integration,
        {
          // A legacy webhook keeps verifying until the connection is migrated.
          webhookSecret: stored.webhookSecret,
          ...(await this.decryptTokens(attempt)),
          connectionKind: 'github_app',
          installationId,
          installationAccount: {
            login: installation.account.login,
            type: installation.account.type,
          },
          repositories,
          githubUser: attempt.githubUser,
          setupUserId: attempt.userId,
          primaryRepository: {
            fullName: primary.fullName,
            owner: primary.owner,
            defaultBranch: primary.defaultBranch,
          },
          repositoryUrl: primary.url,
        },
        IntegrationConnectionStatus.Connected,
      );
    });
  }

  /**
   * For a stored connection awaiting approval: once the installation appears, starts a fresh
   * repository choice for the user who started Connect and returns its ID.
   */
  async resumePending(
    request: SetupRequest,
    integrationId: IntegrationId,
    config: GitHubIntegrationConfig,
  ): Promise<string | undefined> {
    if (
      !config.pendingReason ||
      config.setupUserId !== request.userId ||
      !config.token ||
      !config.githubUser
    ) {
      return undefined;
    }

    const owner = {
      userId: request.userId,
      organizationId: request.organizationId,
      projectId: request.projectId,
      integrationId,
    };
    return this.callingGitHub(owner, async () => {
      const installations = await this.app.listUserInstallations(config.token!);
      const approved = this.approvedInstallation(installations, {
        organization: config.installationAccount?.login,
        knownInstallationIds: config.pendingKnownInstallationIds ?? [],
      });
      if (!approved) {
        return undefined;
      }

      return this.saveReturnedAttempt({
        ...owner,
        credentials: await this.encryptTokens(
          {
            token: config.token,
            refreshToken: config.refreshToken,
            tokenExpiresAt: config.tokenExpiresAt,
            refreshTokenExpiresAt: config.refreshTokenExpiresAt,
          },
          request.organizationId,
        ),
        githubUser: config.githubUser!,
        installationId: approved.id,
      });
    });
  }

  private approvedInstallation(
    installations: GitHubAppInstallation[],
    pending: NonNullable<ReturnedAttempt['pending']>,
  ): GitHubAppInstallation | undefined {
    if (pending.organization) {
      return installations.find(
        ({ account }) => account.login === pending.organization,
      );
    }
    return installations.find(
      ({ id }) => !pending.knownInstallationIds.includes(id),
    );
  }

  private async recordPending(attempt: ReturnedAttempt): Promise<void> {
    const integration = await this.findIntegration(
      attempt,
      attempt.integrationId,
    );
    const stored = (await this.encryption.decryptConfig(
      integration.config as object,
      IntegrationType.Github,
      attempt.organizationId as OrganizationId,
    )) as GitHubIntegrationConfig;
    if (isUsable(stored)) {
      return;
    }

    const organization = attempt.pending?.organization;
    const written = await this.integrations.writePendingGitHubConnection(
      integration,
      {
        webhookSecret: stored.webhookSecret,
        ...(await this.decryptTokens(attempt)),
        connectionKind: 'github_app',
        pendingReason: 'owner_approval',
        pendingKnownInstallationIds: attempt.pending?.knownInstallationIds,
        installationAccount: organization
          ? { login: organization, type: 'Organization' }
          : undefined,
        githubUser: attempt.githubUser,
        setupUserId: attempt.userId,
      },
    );
    if (!written) {
      this.logger.warn('github_setup_pending_not_recorded', {
        organizationId: attempt.organizationId,
        projectId: attempt.projectId,
        integrationId: attempt.integrationId,
        reason: 'connection_changed_since_read',
      });
    }
  }

  private async requestedAccount(userId: number): Promise<string | undefined> {
    try {
      return await this.app.findRequestedAccount(userId);
    } catch (error) {
      // Only the organization's name is lost; the connection still shows as waiting.
      this.logger.warn('Could not name the account awaiting approval', {
        ...describeSafeError(error),
        ...this.providerDetails(error),
      });
      return undefined;
    }
  }

  private async findOrCreateIntegration(
    request: SetupRequest,
    integrationId?: string,
  ): Promise<Integration> {
    if (integrationId) {
      return this.findIntegration(request, integrationId);
    }

    const where = {
      projectId: request.projectId,
      organizationId: request.organizationId,
      deletedAt: null,
    };
    const existing = await this.prisma.integration.findFirst({
      where: { ...where, type: IntegrationType.Github },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) {
      return existing;
    }

    const nameTaken = await this.prisma.integration.findFirst({
      where: { ...where, name: 'GitHub' },
    });
    return this.prisma.integration.create({
      data: {
        projectId: request.projectId,
        organizationId: request.organizationId,
        type: IntegrationType.Github,
        name: nameTaken ? 'GitHub App' : 'GitHub',
        config: {} as Prisma.InputJsonValue,
        state: IntegrationState.Active,
        connectionStatus: IntegrationConnectionStatus.Pending,
        createdBy: request.userId,
      },
    });
  }

  private async findIntegration(
    request: { organizationId: string; projectId: string },
    integrationId: string,
  ): Promise<Integration> {
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId: request.projectId,
        organizationId: request.organizationId,
        type: IntegrationType.Github,
        deletedAt: null,
      },
    });
    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }
    return integration;
  }

  private async awaitGitHub(attempt: AwaitingGitHub): Promise<string> {
    const state = `${attempt.projectId}.${crypto.randomBytes(32).toString('base64url')}`;
    await this.put(this.stateKey(state), attempt);
    return state;
  }

  private async saveReturnedAttempt(attempt: ReturnedAttempt): Promise<string> {
    const attemptId = crypto.randomBytes(32).toString('base64url');
    await this.put(this.attemptKey(attemptId), attempt);
    return attemptId;
  }

  /** Never recreates a consumed or expired attempt, and keeps its expiry. */
  private async updateAttempt(
    request: SetupRequest,
    attemptId: string,
    attempt: ReturnedAttempt,
  ): Promise<void> {
    const updated = await this.redis
      .getClient()
      .set(
        this.attemptKey(attemptId),
        JSON.stringify(attempt),
        'KEEPTTL',
        'XX',
      );
    if (!updated) {
      throw this.invalidAttempt(request, 'used_or_expired_while_checking');
    }
  }

  private async ownedAttempt(
    request: SetupRequest,
    attemptId: string,
  ): Promise<ReturnedAttempt> {
    const stored = await this.redis.getClient().get(this.attemptKey(attemptId));
    if (!stored) {
      throw this.invalidAttempt(request, 'unknown_expired_or_used');
    }

    const attempt = JSON.parse(stored) as ReturnedAttempt;
    if (
      attempt.userId !== request.userId ||
      attempt.organizationId !== request.organizationId ||
      attempt.projectId !== request.projectId
    ) {
      throw this.refuse(
        { ...request, integrationId: attempt.integrationId },
        'github_setup_attempt_mismatch',
        'This setup was started by another user or for another project',
      );
    }
    return attempt;
  }

  private invalidAttempt(
    request: SetupRequest,
    reason: string,
  ): BadRequestException {
    this.logger.warn('github_setup_attempt_rejected', {
      organizationId: request.organizationId,
      projectId: request.projectId,
      reason,
    });
    return new BadRequestException({
      code: 'github_setup_attempt_invalid',
      message: 'This GitHub setup has expired or was already used',
    });
  }

  private refuse(
    owner: { organizationId: string; projectId: string; integrationId: string },
    code: string,
    message: string,
  ): ForbiddenException {
    this.logger.warn('github_setup_attempt_rejected', {
      organizationId: owner.organizationId,
      projectId: owner.projectId,
      integrationId: owner.integrationId,
      reason: code,
    });
    return new ForbiddenException({ code, message });
  }

  private rejectCallback(
    projectId: string | undefined,
    reason: string,
    details: object = {},
  ): string {
    this.logger.warn('github_setup_attempt_rejected', {
      projectId,
      reason,
      ...details,
    });
    return appPageUrl(projectId, 'failed');
  }

  private async callingGitHub<T>(
    owner: SetupOwner,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof GitHubApiError)) {
        throw error;
      }
      this.logger.error('GitHub refused a setup call', {
        projectId: owner.projectId,
        integrationId: owner.integrationId,
        ...this.providerDetails(error),
      });
      throw new BadGatewayException({
        code: 'github_unavailable',
        message: 'GitHub refused the request. Try connecting again.',
      });
    }
  }

  private providerDetails(error: unknown): object {
    if (error instanceof GitHubApiError) {
      return { operation: error.operation, providerStatus: error.status };
    }
    if (error instanceof GitHubOAuthSettingMissingError) {
      return { missingSetting: error.setting };
    }
    return {};
  }

  private async userToken(attempt: ReturnedAttempt): Promise<string> {
    return (await this.decryptTokens(attempt)).token!;
  }

  private encryptTokens(
    tokens: GitHubIntegrationConfig,
    organizationId: string,
  ): Promise<GitHubIntegrationConfig> {
    return this.encryption.encryptConfig(
      tokens,
      IntegrationType.Github,
      organizationId as OrganizationId,
    );
  }

  private decryptTokens(
    attempt: ReturnedAttempt,
  ): Promise<GitHubIntegrationConfig> {
    return this.encryption.decryptConfig(
      attempt.credentials,
      IntegrationType.Github,
      attempt.organizationId as OrganizationId,
    );
  }

  private async put(key: string, value: object): Promise<void> {
    await this.redis
      .getClient()
      .set(key, JSON.stringify(value), 'PX', ATTEMPT_TTL_MS);
  }

  private async take<T = unknown>(key: string): Promise<T | null> {
    const value = await this.redis.getClient().getdel(key);
    return value ? (JSON.parse(value) as T) : null;
  }

  private stateKey(state: string): string {
    return `github:setup:state:${state}`;
  }

  private attemptKey(attemptId: string): string {
    return `github:setup:attempt:${attemptId}`;
  }
}
