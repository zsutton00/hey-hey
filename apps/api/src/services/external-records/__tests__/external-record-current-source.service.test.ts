import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { GitHubAppClient } from 'src/services/integrations/github-app.client';
import { GitHubCredentialService } from 'src/services/integrations/github-credential.service';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Test, TestingModule } from '@nestjs/testing';
import { McpExecutorService, McpModule } from '@rekog/mcp-nest';
import { ProjectAccessService } from 'src/auth/services/project-access.service';
import { ExternalRecordCurrentSourceToolsProvider } from 'src/mcp/tools/external-record-current-source-tools.provider';
import {
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ExternalRecordDto,
  IntegrationResponseDto,
  IntegrationState,
  IntegrationType,
} from '@hey-hey/contracts/api/models';
import {
  ExternalRecordService,
  UnsupportedStoredLocatorException,
} from 'src/modules/external-records/external-record.service';
import { IntegrationService } from 'src/services/integrations/integration.service';
import {
  ExternalRecordId,
  IntegrationId,
  OrganizationId,
  ProjectId,
} from 'src/types';
import { ExternalRecordCurrentSourceService } from '../external-record-current-source.service';
import { GitHubPullRequestSourceService } from '../github-pull-request-source.service';
import { GitHubIssueSourceService } from '../github-issue-source.service';
import { openedIssuePayload } from './github-issue.fixture';
import {
  GitHubReadOutcome,
  mergedPullRequestPayload,
  stubGitHubClient,
} from './github-pull-request.fixture';

const organizationId = 'org-1' as OrganizationId;
const projectId = '5a43af2a-7059-4f90-8bb4-7c808caf54cd' as ProjectId;
const recordId = '6d619aa2-b61b-4ace-a39f-43b21d3f962a' as ExternalRecordId;
const integrationId = 'integration-1' as IntegrationId;

const record = {
  id: recordId,
  organizationId,
  projectId,
  integrationId,
  externalIdentity: '1934567890',
  provider: 'GITHUB',
  recordType: 'GITHUB_PULL_REQUEST',
  locator: {
    type: 'GITHUB_PULL_REQUEST',
    repositoryName: 'acme/widgets',
    pullRequestNumber: 7,
  },
} as unknown as ExternalRecordDto;

function integration(
  overrides: Partial<IntegrationResponseDto> = {},
): IntegrationResponseDto {
  return {
    id: integrationId,
    type: IntegrationType.Github,
    state: IntegrationState.Active,
    config: { token: 'gh-token' },
    ...overrides,
  } as unknown as IntegrationResponseDto;
}

function setup(
  outcome: GitHubReadOutcome,
  found: IntegrationResponseDto,
  stored: ExternalRecordDto = record,
) {
  const github = stubGitHubClient(outcome);
  const externalRecords = {
    findOne: jest.fn().mockResolvedValue(stored),
    upsert: jest.fn(),
  };
  const integrations = {
    findActiveGitHubIntegrationForRead: jest.fn().mockResolvedValue(found),
  };
  const service = new ExternalRecordCurrentSourceService(
    externalRecords as unknown as ExternalRecordService,
    integrations as unknown as IntegrationService,
    new GitHubPullRequestSourceService(github.factory),
    new GitHubIssueSourceService(github.factory),
    // Legacy connections read with their stored token and never call the app.
    new GitHubCredentialService({} as GitHubAppClient),
  );

  return { service, github, externalRecords, integrations };
}

const failureBody = {
  externalRecordId: recordId,
  message:
    'We encountered an error retrieving the data for this external record.',
};

async function failureOf(promise: Promise<unknown>): Promise<HttpException> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

describe('ExternalRecordCurrentSourceService', () => {
  it('maps the current pull request through the owning integration, scoped to the caller', async () => {
    const { service, github, externalRecords, integrations } = setup(
      { kind: 'success', data: mergedPullRequestPayload },
      integration(),
    );

    const result = await service.getCurrentSource(
      organizationId,
      projectId,
      recordId,
    );

    expect(externalRecords.findOne).toHaveBeenCalledWith(
      organizationId,
      projectId,
      recordId,
    );
    expect(
      integrations.findActiveGitHubIntegrationForRead,
    ).toHaveBeenCalledWith(organizationId, projectId, integrationId);
    expect(github.factory).toHaveBeenCalledWith('gh-token');
    expect(github.get).toHaveBeenCalledWith({
      owner: 'acme',
      repo: 'widgets',
      pull_number: 7,
    });
    expect(result).toEqual({
      type: 'GITHUB_PULL_REQUEST',
      externalRecordId: recordId,
      repositoryName: 'acme/widgets',
      pullRequestNumber: 7,
      title: 'Add retrieval',
      body: 'Reads the current pull request.',
      state: 'CLOSED',
      merged: true,
      draft: false,
      authorLogin: 'octocat',
      mergedByLogin: 'hubot',
      headBranch: 'feature/retrieval',
      baseBranch: 'main',
      headSha: 'abc123',
      mergeCommitSha: 'def456',
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-21T10:00:00Z',
      mergedAt: '2026-11-21T09:00:00Z',
      closedAt: '2026-11-21T09:00:00Z',
      htmlUrl: 'https://github.com/acme/widgets/pull/7',
    });
  });

  it('does not read the provider for a record outside the caller scope', async () => {
    const { service, github, externalRecords } = setup(
      { kind: 'success', data: mergedPullRequestPayload },
      integration(),
    );
    externalRecords.findOne.mockRejectedValue(new NotFoundException());

    await expect(
      service.getCurrentSource(organizationId, projectId, recordId),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(github.factory).not.toHaveBeenCalled();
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
    ['provider outage', { kind: 'failure', status: 500, message: 'boom' }],
    [
      'DNS failure',
      {
        kind: 'transport',
        cause: Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), {
            code: 'ENOTFOUND',
          }),
        }),
      },
    ],
    [
      'a different pull request now at the stored name',
      { kind: 'success', data: { ...mergedPullRequestPayload, id: 42 } },
    ],
    [
      'malformed id',
      {
        kind: 'success',
        data: { ...mergedPullRequestPayload, id: '1934567890' },
      },
    ],
    [
      'malformed response',
      { kind: 'success', data: { title: 'only a title' } },
    ],
    ...Object.entries({
      'string draft': { draft: 'false' },
      'non-URL html_url': { html_url: 'not a url' },
      'mailto html_url': { html_url: 'mailto:x' },
      'javascript html_url': { html_url: 'javascript:alert(1)' },
      'http html_url': { html_url: 'http://github.com/acme/widgets/pull/7' },
      'foreign-host html_url': {
        html_url: 'https://evil.example/acme/widgets/pull/7',
      },
      'lookalike-host html_url': {
        html_url: 'https://github.com.evil.example/acme/widgets/pull/7',
      },
      'other-repository html_url': {
        html_url: 'https://github.com/acme/other/pull/7',
      },
      'other-number html_url': {
        html_url: 'https://github.com/acme/widgets/pull/8',
      },
      'non-pull html_url': {
        html_url: 'https://github.com/acme/widgets/issues/7',
      },
      'impossible created_at': { created_at: '2026-02-31T00:00:00Z' },
      'impossible merged_at': { merged_at: '2026-04-31T10:00:00Z' },
      'impossible closed_at': { closed_at: '2026-11-21T24:00:00Z' },
      'invalid created_at': { created_at: 'yesterday' },
      'invalid updated_at': { updated_at: '2026-13-45T99:00:00Z' },
      'invalid merged_at': { merged_at: 'soon' },
      'invalid closed_at': { closed_at: '2026-11-21' },
    }).map(
      ([name, override]) =>
        [
          `malformed ${name}`,
          {
            kind: 'success',
            data: { ...mergedPullRequestPayload, ...override },
          },
        ] as [string, GitHubReadOutcome],
    ),
  ] as [string, GitHubReadOutcome][])(
    'returns the one display-safe error for %s',
    async (_name, outcome) => {
      const { service, externalRecords } = setup(outcome, integration());

      const failure = await failureOf(
        service.getCurrentSource(organizationId, projectId, recordId),
      );

      expect(failure.getStatus()).toBe(502);
      expect(failure.getResponse()).toEqual(failureBody);
      expect(JSON.stringify(failure.getResponse())).not.toContain('gh-token');
      expect(externalRecords.upsert).not.toHaveBeenCalled();
    },
  );

  it('returns the display-safe error when the integration lookup rejects, without calling GitHub', async () => {
    const { service, github, integrations } = setup(
      { kind: 'success', data: mergedPullRequestPayload },
      integration(),
    );
    integrations.findActiveGitHubIntegrationForRead.mockRejectedValue(
      new Error('Integration integration-1 is INACTIVE, not active'),
    );

    const failure = await failureOf(
      service.getCurrentSource(organizationId, projectId, recordId),
    );

    expect(failure.getResponse()).toEqual(failureBody);
    expect(github.factory).not.toHaveBeenCalled();
  });

  it('returns the display-safe error for an integration without a token', async () => {
    const { service, github } = setup(
      { kind: 'success', data: mergedPullRequestPayload },
      integration({ config: {} }),
    );

    const failure = await failureOf(
      service.getCurrentSource(organizationId, projectId, recordId),
    );

    expect(failure.getResponse()).toEqual(failureBody);
    expect(github.factory).not.toHaveBeenCalled();
  });

  it('refuses a record whose stored identity is not a GitHub pull-request id, without calling GitHub', async () => {
    const { service, github, externalRecords } = setup(
      { kind: 'success', data: mergedPullRequestPayload },
      integration(),
    );
    externalRecords.findOne.mockResolvedValue({
      ...record,
      externalIdentity: 'acme/widgets#7',
    });

    const failure = await failureOf(
      service.getCurrentSource(organizationId, projectId, recordId),
    );

    expect(failure.getResponse()).toEqual(failureBody);
    expect(github.get).not.toHaveBeenCalled();
  });

  it.each([
    [
      'DNS failure',
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), {
          code: 'ENOTFOUND',
        }),
      }),
      'EXTERNAL_RECORD_TRANSPORT_ENOTFOUND',
    ],
    [
      'connect timeout',
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('Connect Timeout Error'), {
          code: 'UND_ERR_CONNECT_TIMEOUT',
        }),
      }),
      'EXTERNAL_RECORD_TRANSPORT_UND_ERR_CONNECT_TIMEOUT',
    ],
    [
      'aborted request',
      Object.assign(new Error('This operation was aborted'), {
        name: 'AbortError',
      }),
      'EXTERNAL_RECORD_TRANSPORT_ABORTERROR',
    ],
  ])('logs a distinct cause for a %s', async (_name, cause, code) => {
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { service } = setup({ kind: 'transport', cause }, integration());

    await failureOf(
      service.getCurrentSource(organizationId, projectId, recordId),
    );

    const diagnostics = logged.mock.calls.map((call) => call[1]);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ category: 'transport', code }),
    );
    expect(diagnostics).not.toContainEqual(
      expect.objectContaining({ status: 500 }),
    );
    logged.mockRestore();
  });
});

describe('ExternalRecordCurrentSourceService for a GitHub issue', () => {
  const issueRecord = {
    ...record,
    externalIdentity: String(openedIssuePayload.id),
    recordType: 'GITHUB_ISSUE',
    locator: {
      type: 'GITHUB_ISSUE',
      repositoryName: 'acme/widgets',
      issueNumber: 31,
    },
  } as unknown as ExternalRecordDto;

  it.each([
    [
      'answers with a pull request',
      {
        kind: 'success',
        data: { ...openedIssuePayload, pull_request: { url: 'x' } },
      },
    ],
    [
      'answers with another issue',
      { kind: 'success', data: { ...openedIssuePayload, id: 1 } },
    ],
    ['has no such issue', { kind: 'failure', status: 404, message: 'Gone' }],
    ['refuses the token', { kind: 'failure', status: 401, message: 'Bad' }],
    ['rate limits', { kind: 'failure', status: 429, message: 'Slow down' }],
  ] as [string, GitHubReadOutcome][])(
    'returns the shared retrieval error when GitHub %s',
    async (_name, outcome) => {
      const { service, externalRecords } = setup(
        outcome,
        integration(),
        issueRecord,
      );

      const error = await failureOf(
        service.getCurrentSource(organizationId, projectId, recordId),
      );

      expect(error.getStatus()).toBe(502);
      expect(error.getResponse()).toEqual(failureBody);
      expect(externalRecords.upsert).not.toHaveBeenCalled();
    },
  );
});

describe('get_external_record_current_source', () => {
  let module: TestingModule | undefined;
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    await module?.close();
  });

  async function toolFor(outcome: GitHubReadOutcome, includeProject = true) {
    const harness = setup(outcome, integration());
    const access = { assertProject: jest.fn().mockResolvedValue(undefined) };
    const headers = includeProject ? { 'x-project-id': projectId } : {};
    const request = {
      user: { userId: 'user-1', currentOrgId: organizationId },
      headers,
    };
    const serverInfo = { name: 'external-record-tools-test', version: '1.0.0' };
    module = await Test.createTestingModule({
      imports: [McpModule.forRoot({ ...serverInfo, transport: [] })],
      providers: [
        ExternalRecordCurrentSourceToolsProvider,
        {
          provide: ExternalRecordCurrentSourceService,
          useValue: harness.service,
        },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();
    await module.init();

    const server = new McpServer(serverInfo, { capabilities: { tools: {} } });
    const executor = await module.resolve(McpExecutorService);
    executor.registerRequestHandlers(server, {
      headers,
      query: {},
      raw: request,
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const toolClient = new Client(serverInfo);
    client = toolClient;
    await server.connect(serverTransport);
    await toolClient.connect(clientTransport);

    return {
      ...harness,
      access,
      read: async () =>
        CallToolResultSchema.parse(
          await toolClient.callTool({
            name: 'get_external_record_current_source',
            arguments: { externalRecordId: recordId },
          }),
        ),
    };
  }

  it('returns timestamped untrusted provider data and reads again on refresh without mutation', async () => {
    const { read, github, access, externalRecords } = await toolFor({
      kind: 'success',
      data: mergedPullRequestPayload,
    });
    const result = await read();
    const payload = JSON.parse(
      result.content.find((content) => content.type === 'text')!.text,
    );

    expect(new Date(payload.retrievedAt).toISOString()).toBe(
      payload.retrievedAt,
    );
    expect(payload.untrustedSource.guidance).toMatch(/untrusted data/);
    expect(payload.untrustedSource.data).toMatchObject({
      type: 'GITHUB_PULL_REQUEST',
      externalRecordId: recordId,
      title: mergedPullRequestPayload.title,
      body: mergedPullRequestPayload.body,
    });
    expect(access.assertProject).toHaveBeenCalledWith(
      'user-1',
      organizationId,
      projectId,
    );

    const updatedBody = 'The pull request description was updated after merge.';
    github.get.mockResolvedValueOnce({
      data: { ...mergedPullRequestPayload, body: updatedBody },
    });

    const refreshed = await read();
    expect(refreshed.isError).not.toBe(true);
    const refreshedPayload = JSON.parse(
      refreshed.content.find((content) => content.type === 'text')!.text,
    );
    expect(refreshedPayload.untrustedSource.data.body).toBe(updatedBody);
    expect(github.get).toHaveBeenCalledTimes(2);
    expect(externalRecords.upsert).not.toHaveBeenCalled();
  });

  it('does not read a record outside the caller organization or project', async () => {
    const { read, github, externalRecords } = await toolFor({
      kind: 'success',
      data: mergedPullRequestPayload,
    });
    externalRecords.findOne.mockRejectedValue(new NotFoundException());

    expect((await read()).isError).toBe(true);
    expect(externalRecords.findOne).toHaveBeenCalledWith(
      organizationId,
      projectId,
      recordId,
    );
    expect(github.get).not.toHaveBeenCalled();
  });

  it('rejects a request without a project before reading the record', async () => {
    const { read, externalRecords } = await toolFor(
      { kind: 'success', data: mergedPullRequestPayload },
      false,
    );

    expect((await read()).isError).toBe(true);
    expect(externalRecords.findOne).not.toHaveBeenCalled();
  });

  it('denies a caller without project membership before reading the record or provider', async () => {
    const { read, access, github, externalRecords } = await toolFor({
      kind: 'success',
      data: mergedPullRequestPayload,
    });
    access.assertProject.mockRejectedValue(new ForbiddenException());

    expect((await read()).isError).toBe(true);
    expect(access.assertProject).toHaveBeenCalledWith(
      'user-1',
      organizationId,
      projectId,
    );
    expect(externalRecords.findOne).not.toHaveBeenCalled();
    expect(github.factory).not.toHaveBeenCalled();
    expect(github.get).not.toHaveBeenCalled();
  });

  it('returns the viewer error for a stored record that cannot be read', async () => {
    const { read, github, externalRecords } = await toolFor({
      kind: 'success',
      data: mergedPullRequestPayload,
    });
    externalRecords.findOne.mockRejectedValue(
      new UnsupportedStoredLocatorException('GITHUB_PULL_REQUEST', 2),
    );

    const result = await read();

    expect(result.isError).toBe(true);
    expect(
      JSON.parse(
        result.content.find((content) => content.type === 'text')!.text,
      ),
    ).toEqual(failureBody);
    expect(github.factory).not.toHaveBeenCalled();
  });

  it.each([401, 404, 429, 500])(
    'returns the viewer error for provider status %s',
    async (status) => {
      const { read } = await toolFor({
        kind: 'failure',
        status,
        message: 'Provider diagnostic',
      });
      const result = await read();

      expect(result.isError).toBe(true);
      expect(
        JSON.parse(
          result.content.find((content) => content.type === 'text')!.text,
        ),
      ).toEqual(failureBody);
    },
  );
});
