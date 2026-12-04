import { HOSTED_PLATFORM_ENVIRONMENTS } from '@hey-hey/contracts/platform-environments';
import { RunEntityReferenceEntityTypeEnum as RunEntityType } from '@hey-hey/contracts/agent-bridge';
import type { RunEntityReference } from '@hey-hey/contracts/agent-bridge';
import axios, { AxiosError, type AxiosAdapter } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EntityContextLoader } from '../agents/entity-context/entity-context-loader';
import { SubmissionToolAuth } from '../agents/submission-tools/submission-tool-auth';
import { OAuthClient } from '../auth/oauth-client';
import { signInInstruction } from '../auth/sign-in-instruction';
import { AgentStartupPromptInput } from '../commands/agent-startup-prompt-input';
import { CredentialStore, type OAuthCredential } from '../credentials/store';
import type { ServerLogger } from '../server/logger';
import { failureMessage, startupFailureDetails } from './failure-message';

const INSTRUCTION = signInInstruction({
  profile: 'e2e',
  environment: HOSTED_PLATFORM_ENVIRONMENTS.staging.host,
});
const SIGN_IN = 'Run `heyhey login --staging --profile e2e` in another terminal to sign in again.';
const SECRET = 'secret-dependency-text';

const task: RunEntityReference = { entityType: RunEntityType.Task, entityId: 'task-1' };
const agentSession: RunEntityReference = {
  entityType: RunEntityType.AgentSession,
  entityId: 'session-1',
};

const savedLogin = (overrides: Partial<OAuthCredential> = {}): OAuthCredential => ({
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  issuedAt: new Date().toISOString(),
  scope: ['read'],
  tokenType: 'Bearer',
  ...overrides,
});

const expiredToken = (): OAuthCredential =>
  savedLogin({ expiresAt: new Date(Date.now() - 1000).toISOString() });

const platformAnswers =
  (status: number, headers: Record<string, string> = {}): AxiosAdapter =>
  (config) =>
    Promise.reject(
      new AxiosError(
        SECRET,
        'ERR_BAD_RESPONSE',
        config,
        {},
        {
          status,
          statusText: SECRET,
          data: { message: SECRET },
          headers,
          config,
        },
      ),
    );

/** Starts a session with only the saved login and the network faked. */
const startSession = async (
  login: OAuthCredential | null | Error,
  entity: RunEntityReference = task,
): Promise<{ message: string; logged: string }> => {
  const store = new CredentialStore();
  vi.spyOn(store, 'retrieve').mockImplementation(() =>
    login instanceof Error ? Promise.reject(login) : Promise.resolve(login),
  );
  vi.spyOn(store, 'delete').mockResolvedValue(undefined);

  const error = vi.fn();
  const logger: ServerLogger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error,
    child: () => logger,
  };
  const apiBaseUrl = 'https://platform.test/api/v1';
  const auth = new SubmissionToolAuth(
    new OAuthClient({ credentialStore: store, config: { baseUrl: 'https://platform.test' } }),
    INSTRUCTION,
  );
  const startup = new AgentStartupPromptInput({
    auth,
    apiBaseUrl,
    logger,
    entityContextLoader: new EntityContextLoader({ auth, apiBaseUrl, logger }),
  });

  const failure: unknown = await startup
    .resolve({ runEntity: entity, organizationId: 'org-1', projectId: 'project-1' })
    .then(
      () => null,
      (caught: unknown) => caught,
    );

  return {
    message: failureMessage('STARTUP_FAILED', [], {
      ...startupFailureDetails(failure),
      reference: 'run r1',
    }),
    logged: JSON.stringify(error.mock.calls),
  };
};

const expected = (cause: string, recovery: string): string =>
  [
    'The session could not start because its preparation failed.',
    `**Cause:** ${cause}.`,
    '**Reference:** `run r1`',
    recovery,
  ].join('\n\n');

describe('why a session could not start', () => {
  const originalAdapter = axios.defaults.adapter;

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected fetch')));
    axios.defaults.adapter = platformAnswers(500);
  });

  afterEach(() => {
    Object.assign(axios.defaults, { adapter: originalAdapter });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ['a task', task],
    ['an Agent Session', agentSession],
  ])('says the CLI is signed out when starting from %s', async (_name, entity) => {
    const { message, logged } = await startSession(null, entity);

    expect(message).toBe(
      expected(
        'This CLI is signed out of your account',
        `${SIGN_IN} Then send your message again.`,
      ),
    );
    expect(logged).toContain('Not authenticated. Please login first.');
    expect(logged).toContain('"signedOutCause":"missing"');
  });

  it('says the login expired', async () => {
    const { message } = await startSession(
      savedLogin({ issuedAt: new Date(Date.now() - 31 * 86_400_000).toISOString() }),
    );

    expect(message).toContain('signed out of your account because its login expired.');
    expect(message).toContain(SIGN_IN);
  });

  it('says the saved login could not be read', async () => {
    const { message } = await startSession(new Error(SECRET));

    expect(message).toContain('The saved login could not be read.');
    expect(message).toContain(SIGN_IN);
    expect(message).not.toContain(SECRET);
  });

  it('asks for sign-in when the refresh token is rejected', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: 'invalid_grant', error_description: SECRET }), {
        status: 400,
      }),
    );

    const { message, logged } = await startSession(expiredToken());

    expect(message).toContain('This CLI is signed out of your account.');
    expect(message).toContain(SIGN_IN);
    expect(message).not.toContain(SECRET);
    expect(logged).toContain(SECRET);
  });

  it('does not ask for sign-in when a refresh fails temporarily', async () => {
    vi.mocked(fetch).mockRejectedValue(new Error(SECRET));

    const { message } = await startSession(expiredToken());

    expect(message).toBe(
      expected(
        'The login could not be refreshed',
        'Check your connection, then send your message again.',
      ),
    );
  });

  it.each([
    [401, {}, "The platform rejected this CLI's login.", SIGN_IN],
    [403, {}, 'Access to the task was refused.', 'Check your access to the project'],
    [404, {}, 'The task was not found.', 'start from an existing item'],
    [429, { 'retry-after': '30' }, 'The platform is limiting requests.', 'Wait 30 seconds'],
    [503, {}, 'The platform failed while reading the task (HTTP 503).', 'Wait a moment'],
  ])('explains a task read answered with %i', async (status, headers, cause, recovery) => {
    axios.defaults.adapter = platformAnswers(status, headers);

    const { message, logged } = await startSession(savedLogin());

    expect(message).toContain(cause);
    expect(message).toContain(recovery);
    expect(message).not.toContain(SECRET);
    expect(logged).toContain(`"httpStatus":${String(status)}`);
  });

  it('explains an unreachable platform', async () => {
    axios.defaults.adapter = (config) =>
      Promise.reject(new AxiosError(SECRET, 'ECONNREFUSED', config, {}));

    const { message } = await startSession(savedLogin());

    expect(message).toContain('The platform could not be reached while reading the task.');
    expect(message).toContain('Check your network');
    expect(message).not.toContain(SECRET);
  });

  it('explains task data it cannot use', async () => {
    axios.defaults.adapter = (config) =>
      Promise.resolve({
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { success: true, data: { id: SECRET } },
      });

    const { message } = await startSession(savedLogin());

    expect(message).toContain('The platform returned task data this CLI cannot use.');
    expect(message).toContain('Update the CLI');
    expect(message).not.toContain(SECRET);
  });
});
