/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return -- table rows and response bodies are read loosely */
import { generateKeyPairSync } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Logger,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OrganizationGuard } from '../auth/guards/organization.guard';
import { ProjectAccessGuard } from '../auth/guards/project-access.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { GitHubAppCallbackController } from '../controllers/github-app-callback.controller';
import { IntegrationController } from '../controllers/integration.controller';
import { RedisService } from '../core/redis/redis.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigEncryptionService } from '../services/config-encryption.service';
import { ConnectionTestService } from '../services/connection-test.service';
import { GitHubAppSetupService } from '../services/integrations/github-app-setup.service';
import { GitHubAppClient } from '../services/integrations/github-app.client';
import { GitHubCredentialService } from '../services/integrations/github-credential.service';
import { GitHubOAuthService } from '../services/integrations/github-oauth.service';
import { GitHubRepositoryService } from '../services/integrations/github-repository.service';
import { GitHubWebhookService } from '../services/integrations/github-webhook.service';
import { IntegrationService } from '../services/integrations/integration.service';
import { JobEnqueueingService } from '../services/job-enqueuing.service';
import { UserSuggestionService } from '../services/user-suggestion.service';

type Row = Record<string, any>;

/** The slice of the integrations table these paths use. */
function integrationTable() {
  const rows: Row[] = [];
  let next = 0;
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([key, value]) =>
      key === 'config'
        ? isDeepStrictEqual(row[key], value.equals)
        : row[key] === value,
    );
  /** Runs once, immediately before the next write reaches the table. */
  const beforeWrite: Array<() => Promise<unknown>> = [];

  return {
    rows,
    beforeWrite,
    findFirst: async ({ where }: { where: Row }) =>
      rows.find((row) => matches(row, where)) ?? null,
    create: async ({ data }: { data: Row }) => {
      const row = {
        id: `integration-${++next}`,
        targetType: 'ORGANIZATION',
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastConnectionCheck: null,
        lastSuccessfulSync: null,
        errorMessage: null,
        ...data,
      };
      rows.push(row);
      return row;
    },
    update: async ({ where, data }: { where: Row; data: Row }) => {
      await beforeWrite.shift()?.();
      return Object.assign(rows.find((row) => row.id === where.id)!, data);
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      await beforeWrite.shift()?.();
      const found = rows.filter((row) => matches(row, where));
      found.forEach((row) => Object.assign(row, data));
      return { count: found.length };
    },
  };
}

function memoryRedis() {
  const values = new Map<string, { value: string; expiresAt: number }>();
  const get = async (key: string) => {
    const entry = values.get(key);
    return entry && entry.expiresAt > Date.now() ? entry.value : null;
  };

  return {
    get,
    set: async (key: string, value: string, mode: string, arg: unknown) => {
      // 'PX' <ttl> creates; 'KEEPTTL' 'XX' only replaces a live value.
      if (mode === 'PX') {
        values.set(key, { value, expiresAt: Date.now() + Number(arg) });
        return 'OK';
      }
      if ((await get(key)) === null) {
        return null;
      }
      values.set(key, { value, expiresAt: values.get(key)!.expiresAt });
      return 'OK';
    },
    getdel: async (key: string) => {
      const value = await get(key);
      values.delete(key);
      return value;
    },
  };
}

interface FakeInstallation {
  account: string;
  repositories: number[];
}

function pageOf<T>(items: T[], url: URL): T[] {
  const page = Number(url.searchParams.get('page'));
  return items.slice((page - 1) * 100, page * 100);
}

/** GitHub as seen over the network. */
function fakeGitHub() {
  const installations = new Map<number, FakeInstallation>();
  /** Which installations each GitHub user can reach, by the code they return with. */
  const users = new Map<string, number[]>();
  const revoked: string[] = [];
  const minted: Row[] = [];
  const requests = [{ account: { login: 'initech' }, requester: { id: 7 } }];
  /** Runs once, while GitHub is still answering the next installation list. */
  const whileListing: Array<() => Promise<unknown>> = [];

  const repository = (id: number, account: string) => ({
    id,
    name: `repo-${id}`,
    full_name: `${account}/repo-${id}`,
    private: true,
    default_branch: 'main',
    html_url: `https://github.com/${account}/repo-${id}`,
    owner: { login: account },
  });
  const installation = (id: number) => ({
    id,
    app_id: 42,
    account: {
      login: installations.get(id)!.account,
      type: 'Organization',
    },
    suspended_at: null,
  });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

  const handle = async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const token = String(
      (init.headers as Record<string, string>)?.Authorization ?? '',
    ).replace('Bearer ', '');
    const path = url.pathname;

    if (path === '/login/oauth/access_token') {
      const params = new URLSearchParams(init.body as string);
      if (params.get('grant_type') === 'refresh_token') {
        if (
          params.get('client_id') !== 'app-client' ||
          params.get('refresh_token') !== 'refresh-ada'
        ) {
          return json({ error: 'bad_refresh_token' }, 400);
        }
        return json({
          access_token: 'user-ada',
          refresh_token: 'refresh-ada',
          expires_in: 3600,
        });
      }
      const code = params.get('code');
      return json({
        access_token: `user-${code}`,
        refresh_token: `refresh-${code}`,
        expires_in: 3600,
      });
    }
    const login = token.replace('user-', '');
    if (path === '/user') {
      return json({ id: 7, login });
    }
    if (path === '/user/installations') {
      await whileListing.shift()?.();
      const mine = (users.get(login) ?? []).filter((id) =>
        installations.has(id),
      );
      return json({ installations: mine.map(installation) });
    }
    let found = path.match(/^\/user\/installations\/(\d+)\/repositories$/);
    if (found) {
      const { account, repositories } = installations.get(Number(found[1]))!;
      return json({
        repositories: pageOf(repositories, url).map((id) =>
          repository(id, account),
        ),
      });
    }
    if (path === '/app/installation-requests') {
      return json(pageOf(requests, url));
    }
    found = path.match(/^\/app\/installations\/(\d+)(\/access_tokens)?$/);
    if (found) {
      const id = Number(found[1]);
      const target = installations.get(id);
      if (!target) {
        return json({}, 404);
      }
      if (!found[2]) {
        return json(installation(id));
      }
      const body = JSON.parse(init.body as string);
      const wanted: number[] = body.repository_ids ?? [];
      if (wanted.some((repo) => !target.repositories.includes(repo))) {
        return json({}, 422);
      }
      minted.push({ installationId: id, ...body });
      return json({ token: `installation-${id}` });
    }
    if (path === '/installation/repositories') {
      const { account, repositories } = installations.get(
        Number(token.replace('installation-', '')),
      )!;
      return json({
        repositories: repositories.map((id) => repository(id, account)),
      });
    }
    if (path.endsWith('/token') && init.method === 'DELETE') {
      revoked.push(JSON.parse(init.body as string).access_token);
      return new Response(null, { status: 204 });
    }
    return json({}, 404);
  };

  return {
    installations,
    users,
    revoked,
    minted,
    requests,
    whileListing,
    handle,
  };
}

const signedIn: CanActivate = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    req.user = { userId: req.headers['x-user'] };
    return true;
  },
};

const ACME = { organizationId: 'org-a', projectId: projectUuid(1) };
const GLOBEX = { organizationId: 'org-b', projectId: projectUuid(2) };

function projectUuid(n: number): string {
  return `00000000-0000-4000-8000-00000000000${n}`;
}

type Project = typeof ACME;

const base = ({ organizationId, projectId }: Project) =>
  `/api/v1/organizations/${organizationId}/projects/${projectId}/integrations`;

describe('Connecting a project through the GitHub App', () => {
  const environment = { ...process.env };
  let app: INestApplication;
  let table: ReturnType<typeof integrationTable>;
  let github: ReturnType<typeof fakeGitHub>;
  let encryption: ConfigEncryptionService;

  beforeAll(() => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    Object.assign(process.env, {
      API_BASE_URL: 'https://api.example',
      APP_BASE_URL: 'https://app.example',
      GITHUB_APP_ID: '42',
      GITHUB_APP_PRIVATE_KEY: privateKey,
      GITHUB_APP_CLIENT_ID: 'app-client',
      GITHUB_APP_CLIENT_SECRET: 'app-secret',
      GITHUB_APP_SLUG: 'hey-hey-test',
    });
  });

  afterAll(() => {
    process.env = environment;
  });

  beforeEach(async () => {
    table = integrationTable();
    github = fakeGitHub();
    github.installations.set(100, { account: 'acme', repositories: [1, 2] });
    github.installations.set(200, { account: 'globex', repositories: [3] });
    github.users.set('ada', [100]);
    github.users.set('gil', [200]);
    jest.spyOn(global, 'fetch').mockImplementation(github.handle);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const redis = memoryRedis();
    encryption = new ConfigEncryptionService({
      createFromEnvironment: () => ({
        getProviderType: () => 'test',
        getCurrentVersion: () => 'v1',
        getKey: async () => Buffer.alloc(32, 1),
      }),
    } as never);

    const moduleRef = await Test.createTestingModule({
      controllers: [IntegrationController, GitHubAppCallbackController],
      providers: [
        IntegrationService,
        GitHubAppSetupService,
        GitHubAppClient,
        GitHubCredentialService,
        GitHubOAuthService,
        GitHubRepositoryService,
        ConnectionTestService,
        { provide: ConfigEncryptionService, useValue: encryption },
        { provide: PrismaService, useValue: { integration: table } },
        { provide: RedisService, useValue: { getClient: () => redis } },
        {
          provide: GitHubWebhookService,
          useValue: { cleanupAllWebhooks: jest.fn() },
        },
        { provide: JobEnqueueingService, useValue: {} },
        { provide: UserSuggestionService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(OrganizationGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ProjectAccessGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  async function start(project: Project, user: string): Promise<string> {
    const response = await http()
      .post(`${base(project)}/github/app/setup-attempts`)
      .set('x-user', user)
      .send({});
    expect(response.status).toBe(201);
    return new URL(response.body.url).searchParams.get('state')!;
  }

  /** GitHub sends the browser back; returns where the API sends it next. */
  async function comeBack(query: Record<string, string>): Promise<URL> {
    const response = await http()
      .get('/api/v1/integrations/github/callback')
      .query(query);
    expect(response.status).toBe(302);
    return new URL(response.headers.location!);
  }

  async function authorize(
    project: Project,
    user: string,
    login: string,
    extra: Record<string, string> = {},
  ): Promise<string> {
    const state = await start(project, user);
    const next = await comeBack({ state, code: login, ...extra });
    expect(next.pathname).toBe(`/projects/${project.projectId}`);
    return next.searchParams.get('githubSetup')!;
  }

  const choices = (project: Project, user: string, attempt: string) =>
    http()
      .get(`${base(project)}/github/app/setup-attempts/${attempt}/repositories`)
      .set('x-user', user);

  const complete = (
    project: Project,
    user: string,
    attempt: string,
    installationId: number,
    repositoryIds: number[],
  ) =>
    http()
      .post(`${base(project)}/github/app/setup-attempts/${attempt}/complete`)
      .set('x-user', user)
      .send({ installationId, repositoryIds });

  async function connect(
    project: Project,
    user: string,
    login: string,
    installationId: number,
    repositoryIds: number[],
  ): Promise<string> {
    const attempt = await authorize(project, user, login);
    const response = await complete(
      project,
      user,
      attempt,
      installationId,
      repositoryIds,
    );
    expect(response.status).toBe(201);
    return response.body.id;
  }

  const testConnection = (project: Project, user: string, id: string) =>
    http()
      .post(`${base(project)}/${id}/test-connection`)
      .set('x-user', user);

  const stored = () => JSON.stringify(table.rows);

  it('connects two organizations through one fixed callback', async () => {
    await connect(ACME, 'user-a', 'ada', 100, [1]);
    await connect(GLOBEX, 'user-g', 'gil', 200, [3]);

    expect(
      table.rows.map((row) => [row.projectId, row.config.repositories[0].id]),
    ).toEqual([
      [ACME.projectId, 1],
      [GLOBEX.projectId, 3],
    ]);
    expect(table.rows[0]!.connectionStatus).toBe('CONNECTED');
    expect(table.rows[0]!.config.token._encrypted).toBe(true);
    expect(stored()).not.toContain('user-ada');
  });

  it('writes nothing to a project until the signed-in user completes', async () => {
    const attempt = await authorize(ACME, 'user-a', 'ada');
    const response = await choices(ACME, 'user-a', attempt);

    expect(response.body.installations).toEqual([
      { id: 100, accountLogin: 'acme', accountType: 'Organization' },
    ]);
    expect(response.body.repositories.map((repo: Row) => repo.id)).toEqual([
      1, 2,
    ]);
    expect(table.rows[0]!.config).toEqual({});
  });

  it('reuses an installation and disconnects one project without the other', async () => {
    const first = await connect(ACME, 'user-a', 'ada', 100, [1]);
    await connect(GLOBEX, 'user-a', 'ada', 100, [2]);
    const other = structuredClone(table.rows[1]);

    const response = await http()
      .delete(`${base(ACME)}/${first}`)
      .set('x-user', 'user-a');

    expect(response.status).toBe(200);
    expect(table.rows[0]!.deletedAt).not.toBeNull();
    expect(table.rows[1]).toEqual(other);
    expect(github.revoked).toEqual([]);
    const health = await testConnection(GLOBEX, 'user-a', table.rows[1]!.id);
    expect(health.body.connectionStatus).toBe('CONNECTED');
    expect(github.installations.has(100)).toBe(true);
  });

  it('offers the install page to a user with no installation', async () => {
    const state = await start(ACME, 'user-a');

    const next = await comeBack({ state, code: 'newcomer' });

    expect(next.pathname).toBe('/apps/hey-hey-test/installations/new');
  });

  it('waits for an owner, then finishes once the installation appears', async () => {
    const attempt = await authorize(ACME, 'user-a', 'ada', {
      setup_action: 'request',
    });
    const waiting = await choices(ACME, 'user-a', attempt);
    const [row] = table.rows;

    expect(waiting.body).toMatchObject({
      status: 'pending_owner_approval',
      pendingOrganization: 'initech',
    });
    expect(row!.connectionStatus).toBe('PENDING');
    expect(row!.config.repositories).toBeUndefined();

    github.installations.set(300, { account: 'initech', repositories: [9] });
    github.users.set('ada', [100, 300]);
    row!.config.tokenExpiresAt = new Date(0).toISOString();

    // Someone else in the project cannot finish another user's Connect.
    const other = await testConnection(ACME, 'user-b', row!.id);
    expect(other.body.details?.setupAttemptId).toBeUndefined();

    const check = await testConnection(ACME, 'user-a', row!.id);
    expect(Date.parse(row!.config.tokenExpiresAt)).toBeGreaterThan(Date.now());
    const response = await complete(
      ACME,
      'user-a',
      check.body.details.setupAttemptId,
      300,
      [9],
    );

    expect(response.status).toBe(201);
    expect(row!.connectionStatus).toBe('CONNECTED');
    expect(row!.config.pendingReason).toBeUndefined();
  });

  it('waits for the requested owner even when GitHub cannot name them', async () => {
    github.requests.length = 0;
    const attempt = await authorize(ACME, 'user-a', 'ada', {
      setup_action: 'request',
    });
    await choices(ACME, 'user-a', attempt).expect(200);
    const [row] = table.rows;

    github.installations.set(400, { account: 'unrelated', repositories: [10] });
    github.users.set('ada', [100, 400]);

    const waiting = await choices(ACME, 'user-a', attempt).expect(200);
    expect(waiting.body).toMatchObject({
      status: 'pending_owner_approval',
      installations: [],
      repositories: [],
    });
    const early = await testConnection(ACME, 'user-a', row!.id);
    expect(early.body.details?.setupAttemptId).toBeUndefined();

    github.installations.set(300, { account: 'initech', repositories: [9] });
    github.users.set('ada', [100, 400, 300]);
    const stillWaiting = await testConnection(ACME, 'user-a', row!.id);
    expect(stillWaiting.body.details?.setupAttemptId).toBeUndefined();
    expect(row!.connectionStatus).toBe('PENDING');
  });

  it('names the awaited organization from a later page of requests', async () => {
    const others = Array.from({ length: 100 }, (_, index) => ({
      account: { login: `other-${index}` },
      requester: { id: 1000 + index },
    }));
    github.requests.unshift(...others);

    const attempt = await authorize(ACME, 'user-a', 'ada', {
      setup_action: 'request',
    });
    const waiting = await choices(ACME, 'user-a', attempt);

    expect(waiting.body.pendingOrganization).toBe('initech');
  });

  it('does not reopen a setup that finished while approval was being checked', async () => {
    const attempt = await authorize(ACME, 'user-a', 'ada', {
      setup_action: 'request',
    });
    github.installations.set(300, { account: 'initech', repositories: [9] });
    github.users.set('ada', [100, 300]);
    github.whileListing.push(async () => {
      await choices(ACME, 'user-a', attempt).expect(200);
      await complete(ACME, 'user-a', attempt, 300, [9]).expect(201);
    });

    await choices(ACME, 'user-a', attempt).expect(400);

    await complete(ACME, 'user-a', attempt, 100, [1]).expect(400);
    expect(table.rows[0]!.config.installationId).toBe(300);
  });

  it('keeps a connection that completed while the wait was being recorded', async () => {
    const attempt = await authorize(ACME, 'user-a', 'ada', {
      setup_action: 'request',
    });
    table.beforeWrite.push(async () => {
      github.installations.set(300, { account: 'initech', repositories: [9] });
      github.users.set('ada', [100, 300]);
      await choices(ACME, 'user-a', attempt).expect(200);
      await complete(ACME, 'user-a', attempt, 300, [9]).expect(201);
    });

    await choices(ACME, 'user-a', attempt).expect(200);

    expect(table.rows[0]!.connectionStatus).toBe('CONNECTED');
    expect(table.rows[0]!.config.installationId).toBe(300);
  });

  it('connects at most 500 repositories', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => index + 1);
    github.installations.set(100, { account: 'acme', repositories: ids });
    const attempt = await authorize(ACME, 'user-a', 'ada');

    await complete(ACME, 'user-a', attempt, 100, ids).expect(400);
    await complete(ACME, 'user-a', attempt, 100, ids.slice(0, 500)).expect(201);
  });

  it('creates nothing for a replayed, expired or mismatched setup', async () => {
    await connect(ACME, 'user-a', 'ada', 100, [1]);
    const state = await start(ACME, 'user-a');
    const attempt = (await comeBack({ state, code: 'ada' })).searchParams.get(
      'githubSetup',
    )!;
    const before = stored();

    expect(
      (await comeBack({ state, code: 'ada' })).searchParams.get('githubSetup'),
    ).toBe('failed');
    // The state GitHub saw is not the ID that can complete.
    expect((await complete(ACME, 'user-a', state, 100, [2])).status).toBe(400);
    expect((await complete(ACME, 'user-b', attempt, 100, [2])).status).toBe(
      403,
    );
    expect((await complete(GLOBEX, 'user-a', attempt, 100, [2])).status).toBe(
      403,
    );
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
    expect((await complete(ACME, 'user-a', attempt, 100, [2])).status).toBe(
      400,
    );
    expect(stored()).toBe(before);
  });

  it('completes an attempt only once', async () => {
    const attempt = await authorize(ACME, 'user-a', 'ada');
    await complete(ACME, 'user-a', attempt, 100, [1]).expect(201);

    await complete(ACME, 'user-a', attempt, 100, [2]).expect(400);

    expect(table.rows[0]!.config.repositories).toHaveLength(1);
  });

  it('rejects an installation or repository GitHub does not list for the user', async () => {
    const attempt = await authorize(ACME, 'user-a', 'ada');

    const repository = await complete(ACME, 'user-a', attempt, 100, [1, 3]);
    const installation = await complete(ACME, 'user-a', attempt, 200, [3]);

    expect(repository.status).toBe(403);
    expect(installation.status).toBe(403);
    expect(table.rows[0]!.config).toEqual({});
  });

  it('rejects standalone OAuth endpoints and generic GitHub creation', async () => {
    for (const path of ['authorize', 'callback']) {
      await http()
        .get(`${base(ACME)}/github/${path}`)
        .set('x-user', 'user-a')
        .expect(404);
    }
    await http()
      .post(base(ACME))
      .set('x-user', 'user-a')
      .send({
        type: 'GITHUB',
        name: 'Manual GitHub',
        config: { token: 'manual-token' },
        targetType: 'USER',
      })
      .expect(400);
    expect(table.rows).toHaveLength(0);
  });

  it('rejects generic GitHub config changes and allows selecting a confirmed primary repository', async () => {
    const id = await connect(ACME, 'user-a', 'ada', 100, [1, 2]);
    const path = `${base(ACME)}/${id}`;
    const config = table.rows[0]!.config;
    await http()
      .patch(path)
      .set('x-user', 'user-a')
      .send({ config: { token: 'manual-token', installationId: 200 } })
      .expect(400);
    expect(table.rows[0]!.config).toEqual(config);
    expect(config).not.toHaveProperty('webhookSecret');

    await http()
      .patch(path)
      .set('x-user', 'user-a')
      .send({ name: 'My project repositories' })
      .expect(200);
    expect(table.rows[0]!.name).toBe('My project repositories');

    const listed = await http()
      .get(`${path}/repositories?page=2&limit=1`)
      .set('x-user', 'user-a')
      .expect(200);
    expect(listed.body.data).toMatchObject([{ fullName: 'acme/repo-2' }]);

    await http()
      .patch(`${path}/repositories/primary`)
      .set('x-user', 'user-a')
      .send({ fullName: 'globex/repo-3' })
      .expect(400);
    await http()
      .patch(`${path}/repositories/primary`)
      .set('x-user', 'user-a')
      .send({ fullName: 'acme/repo-2' })
      .expect(200);
    expect(table.rows[0]!.config.primaryRepository.fullName).toBe(
      'acme/repo-2',
    );
  });

  it('keeps a newly confirmed binding when its previous primary repository is being changed', async () => {
    const id = await connect(ACME, 'user-a', 'ada', 100, [1, 2]);
    const next = await authorize(ACME, 'user-a', 'ada');
    table.beforeWrite.push(async () => {
      const confirmed = await complete(ACME, 'user-a', next, 100, [1]);
      expect(confirmed.status).toBe(201);
    });

    await http()
      .patch(`${base(ACME)}/${id}/repositories/primary`)
      .set('x-user', 'user-a')
      .send({ fullName: 'acme/repo-2' })
      .expect(409);

    expect(table.rows[0]!.config.repositories.map(({ id }: Row) => id)).toEqual(
      [1],
    );
  });

  it('reports lost repository access and a removed installation', async () => {
    const id = await connect(ACME, 'user-a', 'ada', 100, [1, 2]);

    github.installations.set(100, { account: 'acme', repositories: [1] });
    const lost = await testConnection(ACME, 'user-a', id);
    github.installations.delete(100);
    const removed = await testConnection(ACME, 'user-a', id);

    expect(lost.body.connectionStatus).toBe('ERROR');
    expect(lost.body.message).toContain('acme/repo-2');
    expect(removed.body.connectionStatus).toBe('DISCONNECTED');
    expect(table.rows[0]!.connectionStatus).toBe('DISCONNECTED');
  });

  it('reads with a read-only token limited to the remaining repositories', async () => {
    await connect(ACME, 'user-a', 'ada', 100, [1, 2]);
    github.installations.set(100, { account: 'acme', repositories: [1] });
    const credentials = app.get(GitHubCredentialService);

    const token = await credentials.readToken(table.rows[0]!.config);

    expect(token).toBe('installation-100');
    expect(github.minted.at(-1)).toMatchObject({
      repository_ids: [1],
      permissions: { contents: 'read' },
    });
  });
});
