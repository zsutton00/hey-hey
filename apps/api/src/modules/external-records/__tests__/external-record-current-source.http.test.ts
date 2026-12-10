import { generateKeyPairSync } from 'node:crypto';
import { inspect } from 'node:util';
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import {
  IntegrationState,
  IntegrationType,
} from '@hey-hey/contracts/api/models';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { OrganizationGuard } from 'src/auth/guards/organization.guard';
import { ProjectAccessGuard } from 'src/auth/guards/project-access.guard';
import { HttpExceptionFilter } from 'src/common/filters/http-exception.filter';
import { ExternalRecordCurrentSourceService } from 'src/services/external-records/external-record-current-source.service';
import {
  GITHUB_READ_CLIENT_FACTORY,
  GitHubPullRequestSourceService,
} from 'src/services/external-records/github-pull-request-source.service';
import {
  GitHubReadOutcome,
  mergedPullRequestPayload,
  stubGitHubClient,
} from 'src/services/external-records/__tests__/github-pull-request.fixture';
import { GitHubIssueSourceService } from 'src/services/external-records/github-issue-source.service';
import { openedIssuePayload } from 'src/services/external-records/__tests__/github-issue.fixture';
import { ConfigEncryptionService } from 'src/services/config-encryption.service';
import { GitHubOAuthService } from 'src/services/integrations/github-oauth.service';
import { GitHubAppClient } from 'src/services/integrations/github-app.client';
import { GitHubCredentialService } from 'src/services/integrations/github-credential.service';
import { IntegrationService } from 'src/services/integrations/integration.service';
import { ExternalRecordController } from '../external-record.controller';
import { ExternalRecordService } from '../external-record.service';

const recordId = '3f2a1c9e-7b4d-4e6a-9c1d-2a5b8e7f0c11';
const url = `/api/v1/organizations/org-1/projects/project-1/external-records/${recordId}/current-source`;

const record = {
  id: recordId,
  integrationId: 'integration-1',
  externalIdentity: String(mergedPullRequestPayload.id),
  provider: 'GITHUB',
  recordType: 'GITHUB_PULL_REQUEST',
  locator: {
    type: 'GITHUB_PULL_REQUEST',
    repositoryName: 'acme/widgets',
    pullRequestNumber: 7,
  },
};

interface AppOptions {
  record?: typeof record;
  /** Replaces the integration lookup; defaults to an active GitHub integration with a token. */
  integrations?: Pick<IntegrationService, 'findActiveGitHubIntegrationForRead'>;
}

const activeIntegration = {
  findActiveGitHubIntegrationForRead: jest.fn().mockResolvedValue({
    id: 'integration-1',
    type: IntegrationType.Github,
    state: IntegrationState.Active,
    config: { token: 'gh-token' },
  }),
};

let lastGitHub: ReturnType<typeof stubGitHubClient>;

async function appFor(outcome: GitHubReadOutcome, options: AppOptions = {}) {
  const github = stubGitHubClient(outcome);
  lastGitHub = github;
  const moduleRef = await Test.createTestingModule({
    controllers: [ExternalRecordController],
    providers: [
      ExternalRecordCurrentSourceService,
      GitHubCredentialService,
      GitHubAppClient,
      GitHubPullRequestSourceService,
      GitHubIssueSourceService,
      {
        provide: GITHUB_READ_CLIENT_FACTORY,
        useValue: github.factory,
      },
      {
        provide: ExternalRecordService,
        useValue: {
          findOne: jest.fn().mockResolvedValue(options.record ?? record),
        },
      },
      {
        provide: IntegrationService,
        useValue: options.integrations ?? activeIntegration,
      },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(OrganizationGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(ProjectAccessGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const app = moduleRef.createNestApplication();
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();

  return app;
}

describe('GET external-records/:id/current-source through the production filter', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app.close();
  });

  it.each([
    [
      'authentication',
      { kind: 'failure', status: 401, message: 'Bad credentials' },
    ],
    ['absence', { kind: 'failure', status: 404, message: 'Not Found' }],
    [
      'rate limit',
      {
        kind: 'failure',
        status: 403,
        message: 'rate limit exceeded',
        headers: { 'x-ratelimit-remaining': '0' },
      },
    ],
    [
      'malformed response',
      { kind: 'success', data: { title: 'only a title' } },
    ],
  ] as [string, GitHubReadOutcome][])(
    'sends exactly the generated 502 error body for %s',
    async (_name, outcome) => {
      app = await appFor(outcome);

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual({
        externalRecordId: recordId,
        message:
          'We encountered an error retrieving the data for this external record.',
      });
    },
  );

  it.each([
    [
      'html_url',
      { html_url: 'mailto:x' },
      'html_url: not a GitHub pull-request URL',
    ],
    [
      'created_at',
      { created_at: '2026-02-31T00:00:00Z' },
      'created_at: not a valid date-time',
    ],
  ])(
    'logs the failing %s path, not its value, and still sends only the generated body',
    async (_field, override, expectedProblem) => {
      const errorLog = jest.spyOn(Logger.prototype, 'error');
      app = await appFor({
        kind: 'success',
        data: { ...mergedPullRequestPayload, ...override },
      });

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual({
        externalRecordId: recordId,
        message:
          'We encountered an error retrieving the data for this external record.',
      });
      const logged = errorLog.mock.calls.find(
        ([message]) => message === 'GitHub pull-request response is malformed',
      );
      const context = logged?.[1] as { problems: string[] };
      expect(context.problems).toEqual([
        expect.stringContaining(expectedProblem),
      ]);
      const everyLogLine = JSON.stringify(errorLog.mock.calls);
      expect(everyLogLine).not.toContain('mailto:x');
      expect(everyLogLine).not.toContain('2026-02-31');
      errorLog.mockRestore();
    },
  );

  it('returns an issue record as the generated issue member', async () => {
    app = await appFor(
      { kind: 'success', data: openedIssuePayload },
      {
        record: {
          ...record,
          externalIdentity: String(openedIssuePayload.id),
          recordType: 'GITHUB_ISSUE',
          locator: {
            type: 'GITHUB_ISSUE',
            repositoryName: 'acme/widgets',
            issueNumber: 31,
          },
        } as unknown as typeof record,
      },
    );

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      type: 'GITHUB_ISSUE',
      externalRecordId: recordId,
      repositoryName: 'acme/widgets',
      issueNumber: 31,
      title: 'Retries never back off',
      body: 'The worker retries in a tight loop.',
      state: 'OPEN',
      stateReason: null,
      authorLogin: 'octocat',
      labels: ['bug', 'needs triage'],
      assigneeLogins: ['hubot'],
      commentCount: 2,
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-21T10:00:00Z',
      closedAt: null,
      htmlUrl: 'https://github.com/acme/widgets/issues/31',
    });
  });

  const expectedBody = {
    externalRecordId: recordId,
    message:
      'We encountered an error retrieving the data for this external record.',
  };

  it('logs a provider failure by category and status only, never its message, stack or body', async () => {
    const sentinel = 'SENTINEL-provider-secret-7f3a';
    const logSpies = (
      ['log', 'warn', 'error', 'debug', 'verbose'] as const
    ).map((level) => jest.spyOn(Logger.prototype, level));
    app = await appFor({
      kind: 'failure',
      status: 500,
      message: `upstream said ${sentinel}`,
      stack: `Error: ${sentinel}\n    at provider (${sentinel}.js:1:1)`,
      responseBody: { message: sentinel, documentation_url: sentinel },
    });

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expectedBody);
    expect(JSON.stringify(response.body) + response.text).not.toContain(
      sentinel,
    );

    const collected = logSpies.flatMap((spy) => spy.mock.calls);
    const everyLog = inspect(collected, { depth: null, maxStringLength: null });
    expect(everyLog).not.toContain(sentinel);
    expect(everyLog).toContain('GitHub pull-request read failed');
    expect(everyLog).toContain('provider_other');
    expect(everyLog).toContain('500');
    logSpies.forEach((spy) => spy.mockRestore());
  });

  it.each([
    ['explicit default port', 'https://github.com:443/acme/widgets/pull/7'],
    ['empty query', 'https://github.com/acme/widgets/pull/7?'],
    ['empty fragment', 'https://github.com/acme/widgets/pull/7#'],
    ['trailing slash', 'https://github.com/acme/widgets/pull/7/'],
    ['extra path segment', 'https://github.com/acme/widgets/pull/7/files'],
    ['encoded segment', 'https://github.com/acme/widgets/pull/%37'],
    ['encoded slash in repository', 'https://github.com/acme%2Fwidgets/pull/7'],
    ['uppercase pull segment', 'https://github.com/acme/widgets/PULL/7'],
    ['leading-zero number', 'https://github.com/acme/widgets/pull/07'],
    ['credentials', 'https://user@github.com/acme/widgets/pull/7'],
    ['uppercase host', 'https://GITHUB.com/acme/widgets/pull/7'],
    ['http scheme', 'http://github.com/acme/widgets/pull/7'],
  ])(
    'sends the generated 502 body for an html_url with %s',
    async (_n, htmlUrl) => {
      app = await appFor({
        kind: 'success',
        data: { ...mergedPullRequestPayload, html_url: htmlUrl },
      });

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual(expectedBody);
    },
  );

  it('reads a GitHub App connection with an installation token for its repositories', async () => {
    const environment = { ...process.env };
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    process.env.GITHUB_APP_ID = '42';
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey;
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ token: 'installation-token' })),
      );
    app = await appFor(
      { kind: 'success', data: mergedPullRequestPayload },
      {
        integrations: {
          findActiveGitHubIntegrationForRead: jest.fn().mockResolvedValue({
            id: 'integration-1',
            config: {
              connectionKind: 'github_app',
              installationId: 100,
              repositories: [{ id: 5 }],
              token: 'user-token',
            },
          }),
        },
      },
    );

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(200);
    expect(lastGitHub.factory).toHaveBeenCalledWith('installation-token');
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body))).toMatchObject({
      repository_ids: [5],
    });
    fetchSpy.mockRestore();
    process.env = environment;
  });

  it('accepts a link whose owner and repository differ only in case', async () => {
    app = await appFor({
      kind: 'success',
      data: {
        ...mergedPullRequestPayload,
        html_url: 'https://github.com/Acme/WIDGETS/pull/7',
      },
    });

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(200);
    expect(response.body.htmlUrl).toBe(
      'https://github.com/Acme/WIDGETS/pull/7',
    );
  });

  const loggerLevels = ['log', 'warn', 'error', 'debug', 'verbose'] as const;

  it.each([
    [
      'missing',
      {
        findOne: null,
        state: IntegrationState.Active,
        type: IntegrationType.Github,
      },
      'EXTERNAL_RECORD_INTEGRATION_MISSING',
    ],
    [
      'wrong provider type',
      {
        findOne: {},
        state: IntegrationState.Active,
        type: IntegrationType.Jira,
      },
      'EXTERNAL_RECORD_INTEGRATION_WRONG_PROVIDER_TYPE',
    ],
    [
      'inactive',
      {
        findOne: {},
        state: IntegrationState.Inactive,
        type: IntegrationType.Github,
      },
      'EXTERNAL_RECORD_INTEGRATION_INACTIVE',
    ],
  ])(
    'logs only the fixed code for a %s integration, read through the real integration service',
    async (_name, stored, code) => {
      const row =
        stored.findOne === null ? null : { ...stored, id: 'integration-1' };
      const integrations = new IntegrationService(
        {
          integration: { findFirst: jest.fn().mockResolvedValue(row) },
        } as never,
        { decryptConfig: jest.fn() } as never,
        {} as never,
        {} as never,
        { refreshAccessToken: jest.fn() } as never,
      );
      const spies = loggerLevels.map((level) =>
        jest.spyOn(Logger.prototype, level),
      );
      app = await appFor(
        { kind: 'success', data: mergedPullRequestPayload },
        { integrations },
      );

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual(expectedBody);
      const output = inspect(
        spies.flatMap((spy) => spy.mock.calls),
        { depth: null, maxStringLength: null },
      );
      expect(output).toContain(code);
      expect(output).not.toContain('Integration unavailable');
      spies.forEach((spy) => spy.mockRestore());
    },
  );

  it.each([
    [
      'missing refresh token',
      {
        token: 'old',
        tokenExpiresAt: new Date(Date.now() + 1000).toISOString(),
      },
      undefined,
      'EXTERNAL_RECORD_INTEGRATION_MISSING_REFRESH_TOKEN',
    ],
    [
      'failed token refresh',
      {
        token: 'old',
        refreshToken: 'r',
        tokenExpiresAt: new Date(Date.now() + 1000).toISOString(),
      },
      new Error('oauth said SENTINEL-oauth-3b7f'),
      'EXTERNAL_RECORD_INTEGRATION_TOKEN_REFRESH_FAILED',
    ],
  ])(
    'logs only the fixed code for a %s, with no raw error text',
    async (_name, config, refreshError, code) => {
      const integrations = new IntegrationService(
        {
          integration: {
            findFirst: jest.fn().mockResolvedValue({
              id: 'integration-1',
              type: IntegrationType.Github,
              state: IntegrationState.Active,
              organizationId: 'org-1',
              config: {},
            }),
            update: jest.fn(),
          },
        } as never,
        { decryptConfig: jest.fn().mockResolvedValue(config) } as never,
        {} as never,
        {} as never,
        {
          refreshAccessToken: jest.fn().mockRejectedValue(refreshError),
        } as never,
      );
      jest
        .spyOn(integrations, 'updateConnectionStatus')
        .mockResolvedValue(undefined as never);
      const spies = loggerLevels.map((level) =>
        jest.spyOn(Logger.prototype, level),
      );
      app = await appFor(
        { kind: 'success', data: mergedPullRequestPayload },
        { integrations },
      );

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual(expectedBody);
      const output = inspect(
        spies.flatMap((spy) => spy.mock.calls),
        { depth: null, maxStringLength: null },
      );
      expect(output).toContain(code);
      expect(output).not.toContain('SENTINEL-oauth-3b7f');
      spies.forEach((spy) => spy.mockRestore());
    },
  );

  describe('the cause of a failed integration lookup', () => {
    const sentinel = 'SENTINEL-lookup-secret-91c4';
    // A real service holding a key that cannot open the stored value.
    const encryption = new ConfigEncryptionService({
      createFromEnvironment: () => ({
        getProviderType: () => 'test',
        getCurrentVersion: () => 'v1',
        getKey: jest.fn().mockResolvedValue(Buffer.alloc(32, 1)),
      }),
    } as never);
    const undecryptable = {
      _encrypted: true,
      data: Buffer.from(sentinel).toString('base64'),
      iv: Buffer.alloc(16).toString('base64'),
      tag: Buffer.alloc(16).toString('base64'),
    };
    const row = {
      id: 'integration-1',
      type: IntegrationType.Github,
      state: IntegrationState.Active,
      organizationId: 'org-1',
      config: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    function lookupFailureLog(
      findFirst: jest.Mock,
      oauth: Partial<GitHubOAuthService> = {},
      update: jest.Mock = jest.fn(),
    ) {
      const integrations = new IntegrationService(
        { integration: { findFirst, update } } as never,
        encryption,
        {} as never,
        {} as never,
        oauth as GitHubOAuthService,
      );

      return async () => {
        const errorLog = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        app = await appFor(
          { kind: 'success', data: mergedPullRequestPayload },
          { integrations },
        );

        const response = await request(app.getHttpServer()).get(url);

        expect(response.status).toBe(502);
        expect(response.body).toEqual(expectedBody);
        expect(lastGitHub.factory).not.toHaveBeenCalled();
        const calls = [...errorLog.mock.calls];
        errorLog.mockRestore();

        return {
          calls,
          failure: calls.find(
            ([message]) =>
              message === 'External Record current-source retrieval failed',
          )?.[1],
        };
      };
    }

    const databaseError = new Prisma.PrismaClientKnownRequestError(sentinel, {
      code: 'P2010',
      clientVersion: 'test',
      meta: { code: '42P01' },
    });

    it('names the error class and database codes', async () => {
      const read = lookupFailureLog(jest.fn().mockRejectedValue(databaseError));

      const { failure } = await read();

      expect(failure).toMatchObject({
        code: 'EXTERNAL_RECORD_INTEGRATION_LOOKUP_FAILED',
        errorName: 'PrismaClientKnownRequestError',
        errorCode: 'P2010',
        databaseCode: '42P01',
      });
      expect(inspect(failure)).not.toContain(sentinel);
    });

    it.each([
      ['while checking token expiry', { token: undecryptable }],
      [
        'while reading the token for the provider call',
        // Decrypts for the expiry check, then fails on the second read.
        { token: 'plain' },
      ],
    ])('reports a decryption failure %s as decryption', async (_n, config) => {
      const decrypt = jest.spyOn(encryption, 'decryptConfig');
      if (config.token === 'plain') {
        const real = ConfigEncryptionService.prototype.decryptConfig;
        decrypt
          .mockImplementationOnce(real.bind(encryption))
          .mockImplementationOnce((_config, type, organizationId) =>
            real.call(
              encryption,
              { token: undecryptable },
              type,
              organizationId,
            ),
          );
      }
      const read = lookupFailureLog(
        jest.fn().mockResolvedValue({ ...row, config }),
      );

      const { failure } = await read();

      expect(failure).toMatchObject({
        code: 'EXTERNAL_RECORD_INTEGRATION_DECRYPTION_FAILED',
        errorName: 'ConfigDecryptionError',
      });
      decrypt.mockRestore();
    });

    const expiring = {
      token: 'old',
      refreshToken: 'r',
      tokenExpiresAt: new Date(Date.now() + 1000).toISOString(),
    };

    it('records why GitHub refused a token refresh, even when saving that fails', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'bad_refresh_token',
            error_description: sentinel,
          }),
          { status: 200 },
        ),
      );
      const environment = jest.replaceProperty(process, 'env', {
        ...process.env,
        GITHUB_CLIENT_ID: 'client',
        GITHUB_CLIENT_SECRET: 'secret',
      });
      const read = lookupFailureLog(
        jest.fn().mockResolvedValue({ ...row, config: expiring }),
        new GitHubOAuthService(),
        jest.fn().mockRejectedValue(databaseError),
      );

      const { failure, calls } = await read();

      expect(failure).toMatchObject({
        code: 'EXTERNAL_RECORD_INTEGRATION_TOKEN_REFRESH_FAILED',
        errorName: 'GitHubTokenRefreshRejectedError',
        providerStatus: 200,
        providerError: 'bad_refresh_token',
      });
      expect(calls).toContainEqual([
        'Could not record a GitHub token refresh failure',
        expect.objectContaining({ errorCode: 'P2010' }),
      ]);
      expect(inspect(calls, { depth: null })).not.toContain(sentinel);
      fetchSpy.mockRestore();
      environment.restore();
    });

    it('names the deployment setting a token refresh could not find', async () => {
      const environment = jest.replaceProperty(process, 'env', {
        ...process.env,
        GITHUB_CLIENT_ID: '',
      });
      const read = lookupFailureLog(
        jest.fn().mockResolvedValue({ ...row, config: expiring }),
        new GitHubOAuthService(),
      );

      const { failure } = await read();

      expect(failure).toMatchObject({
        errorName: 'GitHubOAuthSettingMissingError',
        missingSetting: 'GITHUB_CLIENT_ID',
      });
      environment.restore();
    });
  });

  it('logs the fixed code for an integration without a token', async () => {
    const spy = jest.spyOn(Logger.prototype, 'error');
    app = await appFor(
      { kind: 'success', data: mergedPullRequestPayload },
      {
        integrations: {
          findActiveGitHubIntegrationForRead: jest.fn().mockResolvedValue({
            id: 'integration-1',
            type: IntegrationType.Github,
            state: IntegrationState.Active,
            config: {},
          }),
        },
      },
    );

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expectedBody);
    expect(inspect(spy.mock.calls, { depth: null })).toContain(
      'EXTERNAL_RECORD_INTEGRATION_MISSING_TOKEN',
    );
    spy.mockRestore();
  });

  describe('rate-limit classification from real response headers', () => {
    const sentinel = 'SENTINEL-rate-limit-body-2e8d';

    it.each([
      [
        '403 with retry-after and a nonzero remaining count',
        403,
        { 'Retry-After': '60', 'X-RateLimit-Remaining': '57' },
        'rate_limit',
      ],
      [
        '403 with x-ratelimit-remaining 0 (mixed-case name)',
        403,
        { 'X-RateLimit-Remaining': '0' },
        'rate_limit',
      ],
      ['429 with no headers', 429, {}, 'rate_limit'],
      ['plain 403 with no signal', 403, {}, 'authentication'],
      [
        '403 with only a nonzero remaining count',
        403,
        { 'x-ratelimit-remaining': '57' },
        'authentication',
      ],
    ])(
      'logs only the category and status for a %s, and sends the generated body',
      async (_name, status, headers, category) => {
        const spies = [
          ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
            jest.spyOn(console, level),
          ),
          ...loggerLevels.map((level) => jest.spyOn(Logger.prototype, level)),
        ];
        const errorLog = jest.spyOn(Logger.prototype, 'error');
        app = await appFor({
          kind: 'failure',
          status,
          message: `provider said ${sentinel}`,
          stack: `Error: ${sentinel}\n    at provider (${sentinel}.js:1:1)`,
          responseBody: { message: sentinel, documentation_url: sentinel },
          headers,
        });

        const response = await request(app.getHttpServer()).get(url);

        expect(response.status).toBe(502);
        expect(response.body).toEqual(expectedBody);
        expect(response.text).not.toContain(sentinel);

        const providerLog = errorLog.mock.calls.find(
          ([message]) => message === 'GitHub pull-request read failed',
        );
        expect(providerLog?.[1]).toMatchObject({ category, status });
        const outerLog = errorLog.mock.calls.find(
          ([message]) =>
            message === 'External Record current-source retrieval failed',
        );
        expect(outerLog?.[1]).toMatchObject({ category, status });

        const output = inspect(
          spies.flatMap((spy) => spy.mock.calls),
          { depth: null, maxStringLength: null },
        );
        expect(output).not.toContain(sentinel);
        spies.forEach((spy) => spy.mockRestore());
        errorLog.mockRestore();
      },
    );
  });

  const consoleLevels = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const withRepository = (repositoryName: string) => ({
    ...record,
    locator: { ...record.locator, repositoryName },
  });

  describe('a sentinel repository name', () => {
    const owner = 'zzsentinelowner';
    const repo = 'zzsentinelrepo-7f3a';
    const sentinel = 'zzsentinel';
    let spies: jest.SpyInstance[];

    beforeEach(() => {
      spies = [
        ...consoleLevels.map((level) => jest.spyOn(console, level)),
        ...loggerLevels.map((level) => jest.spyOn(Logger.prototype, level)),
      ];
    });

    afterEach(() => {
      spies.forEach((spy) => spy.mockRestore());
    });

    const collectedOutput = () =>
      inspect(
        spies.flatMap((spy) => spy.mock.calls),
        { depth: null, maxStringLength: null },
      );

    it('appears in no log output on a successful read, and only in the contract-required fields of the response', async () => {
      app = await appFor(
        {
          kind: 'success',
          data: {
            ...mergedPullRequestPayload,
            html_url: `https://github.com/${owner}/${repo}/pull/7`,
          },
        },
        { record: withRepository(`${owner}/${repo}`) },
      );

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(200);
      expect(collectedOutput()).not.toContain(sentinel);
      const { repositoryName, htmlUrl, ...rest } = response.body;
      expect(repositoryName).toBe(`${owner}/${repo}`);
      expect(htmlUrl).toContain(sentinel);
      expect(JSON.stringify(rest)).not.toContain(sentinel);
    });

    it('appears in no log output or response body for a malformed locator', async () => {
      app = await appFor(
        { kind: 'success', data: mergedPullRequestPayload },
        { record: withRepository(`${owner}/${repo}/extra`) },
      );

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual(expectedBody);
      expect(lastGitHub.get).not.toHaveBeenCalled();
      expect(collectedOutput()).not.toContain(sentinel);
      expect(collectedOutput()).toContain('EXTERNAL_RECORD_MALFORMED_LOCATOR');
    });

    it('appears in no log output or response body for a provider failure', async () => {
      app = await appFor(
        { kind: 'failure', status: 401, message: 'Bad credentials' },
        { record: withRepository(`${owner}/${repo}`) },
      );

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual(expectedBody);
      expect(collectedOutput()).not.toContain(sentinel);
      expect(collectedOutput()).toContain('authentication');
    });
  });

  it.each([
    ['empty', ''],
    ['hyphen only', '-'],
    ['underscores only', '___'],
    ['leading hyphen', '-acme'],
    ['trailing hyphen', 'acme-'],
    ['leading underscore', '_acme'],
    ['trailing underscore', 'acme_'],
    ['consecutive hyphens', 'ac--me'],
    ['two underscores', 'ac_me_corp'],
    ['managed suffix too long', 'acme_abcdefghi'],
    ['hyphen in managed suffix', 'acme_ab-cd'],
  ])(
    'sends the generated 502 body when the locator and link agree on an invalid owner (%s)',
    async (_name, owner) => {
      app = await appFor(
        {
          kind: 'success',
          data: {
            ...mergedPullRequestPayload,
            html_url: `https://github.com/${owner}/widgets/pull/7`,
          },
        },
        { record: withRepository(`${owner}/widgets`) },
      );

      const response = await request(app.getHttpServer()).get(url);

      expect(response.status).toBe(502);
      expect(response.body).toEqual(expectedBody);
      expect(lastGitHub.get).not.toHaveBeenCalled();
    },
  );

  it('accepts an ordinary owner made of hyphen-joined segments', async () => {
    app = await appFor(
      {
        kind: 'success',
        data: {
          ...mergedPullRequestPayload,
          html_url: 'https://github.com/acme-corp-2/widgets/pull/7',
        },
      },
      { record: withRepository('acme-corp-2/widgets') },
    );

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(200);
  });

  it('accepts a managed-user owner containing an underscore in both the locator and the link', async () => {
    const managed = {
      ...record,
      locator: {
        ...record.locator,
        repositoryName: 'mona-cat_octo/widgets',
      },
    };
    app = await appFor(
      {
        kind: 'success',
        data: {
          ...mergedPullRequestPayload,
          html_url: 'https://github.com/mona-cat_octo/widgets/pull/7',
        },
      },
      { record: managed },
    );

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      repositoryName: 'mona-cat_octo/widgets',
      htmlUrl: 'https://github.com/mona-cat_octo/widgets/pull/7',
    });
  });

  it('returns the current pull request on success', async () => {
    app = await appFor({ kind: 'success', data: mergedPullRequestPayload });

    const response = await request(app.getHttpServer()).get(url);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      type: 'GITHUB_PULL_REQUEST',
      externalRecordId: recordId,
      htmlUrl: 'https://github.com/acme/widgets/pull/7',
    });
  });
});
