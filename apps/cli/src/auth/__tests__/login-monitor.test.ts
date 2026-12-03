import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EncryptedCredentialFileStore } from '../../credentials/fallback';
import { CredentialStore, type OAuthCredential } from '../../credentials/store';
import type { ServerLogger } from '../../server/logger';
import type { PlatformConnectionState } from '../../server/platform-ws';
import { LoginMonitor } from '../login-monitor';
import { OAuthClient } from '../oauth-client';

const KEY = 'heyhey:oauth:login-monitor';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const credential = (overrides: Partial<OAuthCredential> = {}): OAuthCredential => ({
  accessToken: 'secret-access-token',
  refreshToken: 'secret-refresh-token',
  expiresAt: new Date(Date.now() + HOUR).toISOString(),
  issuedAt: new Date().toISOString(),
  tokenType: 'Bearer',
  ...overrides,
});

describe('LoginMonitor', () => {
  let directory: string;
  let fileStore: EncryptedCredentialFileStore;
  let store: CredentialStore;
  let client: OAuthClient;
  let monitor: LoginMonitor;
  let signedIn: boolean;
  let connection: PlatformConnectionState;
  const connect = vi.fn();
  const warn = vi.fn();
  const fetchMock = vi.fn<typeof fetch>();

  const files = async (): Promise<string[]> =>
    (await fs.readdir(directory)).map((name) => path.join(directory, name));
  const advance = (milliseconds: number): void => {
    vi.setSystemTime(Date.now() + milliseconds);
  };
  const signOutCauses = (): unknown[] =>
    warn.mock.calls
      .filter(([event]) => event === 'auth.account.signed_out')
      .map(([, fields]) => (fields as { cause: string }).cause);

  const startWith = async (saved: OAuthCredential): Promise<void> => {
    await store.store(KEY, saved);
    monitor.start();
    await monitor.check();
    expect(signedIn).toBe(true);
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    connect.mockReset();
    warn.mockReset();
    signedIn = true;
    connection = 'connected';
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'login-monitor-'));
    fileStore = new EncryptedCredentialFileStore(directory);
    store = new CredentialStore(fileStore);
    client = new OAuthClient({ credentialStore: store, credentialKey: KEY });
    client.onAuthChanged((token) => {
      signedIn = token !== null;
    });
    monitor = new LoginMonitor({
      oauthClient: client,
      platformWebSocketManager: { connect, getConnectionState: () => connection },
      signInInstruction: 'Run `heyhey login` in another terminal to sign in again.',
      logger: { warn, info: vi.fn() } as unknown as ServerLogger,
    });
  });

  afterEach(async () => {
    monitor.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('reports removed files once, leaving the open connection alone', async () => {
    await startWith(credential());

    await Promise.all((await files()).map((file) => fs.rm(file)));
    await monitor.check();
    await monitor.check();

    expect(signedIn).toBe(false);
    expect(signOutCauses()).toEqual(['missing']);
    expect(connect).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-');
  });

  it('confirms a corrupted login on a second check before reporting it', async () => {
    await startWith(credential());

    for (const file of await files()) await fs.writeFile(file, '{"v":2');
    await monitor.check();
    expect(signedIn).toBe(true);
    await monitor.check();

    expect(signedIn).toBe(false);
    expect(signOutCauses()).toEqual(['unreadable']);
  });

  it('does not flash signed out for a write that finishes before the second check', async () => {
    await startWith(credential());
    const first = (await files())[0] ?? '';
    const complete = await fs.readFile(first);

    await fs.writeFile(first, complete.subarray(0, 10));
    await monitor.check();
    await fs.writeFile(first, complete);
    await monitor.check();

    expect(signedIn).toBe(true);
    expect(signOutCauses()).toEqual([]);
  });

  it('does not decrypt unchanged files until the slow fallback', async () => {
    await startWith(credential());
    const read = vi.spyOn(store, 'retrieve');

    advance(3_000);
    await monitor.check();
    await monitor.check();
    expect(read).not.toHaveBeenCalled();

    advance(5 * 60_000);
    await monitor.check();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('notices the 30-day limit when reached and keeps expiry as the cause', async () => {
    await startWith(
      credential({
        issuedAt: new Date(Date.now() - 30 * DAY + 60_000).toISOString(),
      }),
    );

    advance(61_000);
    await monitor.check();
    await monitor.check();

    expect(signedIn).toBe(false);
    expect(signOutCauses()).toEqual(['expired']);
  });

  it('notices an expiring token that has no refresh token', async () => {
    await startWith(
      credential({ refreshToken: '', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    );

    advance(45_000);
    await monitor.check();

    expect(signOutCauses()).toEqual(['no-refresh-token']);
  });

  it.each([
    ['a rejected refresh', () => Response.json({ error: 'invalid_grant' }, { status: 400 }), false],
    ['a server error', () => Response.json({ error: 'server_error' }, { status: 500 }), true],
    ['an invalid response', () => new Response('<html>', { status: 502 }), true],
    ['a network failure', () => Promise.reject(new Error('offline')), true],
  ])('after %s, signed in is %s', async (_name, respond, staysSignedIn) => {
    await startWith(credential({ expiresAt: new Date(Date.now() + 60_000).toISOString() }));
    fetchMock.mockImplementation(async () => respond());

    advance(45_000);
    await monitor.check();
    await monitor.check();

    expect(signedIn).toBe(staysSignedIn);
    expect(signOutCauses()).toEqual(staysSignedIn ? [] : ['refresh-rejected']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe('a token renewal that finishes after the saved login changed', () => {
    const renewal = (): Response =>
      Response.json({
        access_token: 'secret-renewed-access',
        refresh_token: 'secret-renewed-refresh',
        expires_in: 3600,
        token_type: 'Bearer',
      });
    const removeFiles = async (): Promise<void> => {
      await Promise.all((await files()).map((file) => fs.rm(file)));
    };
    const otherLogin = credential({ refreshToken: 'secret-other-login-refresh' });
    const otherProcess = (): CredentialStore =>
      new CredentialStore(new EncryptedCredentialFileStore(directory));
    /** Runs `during` once the renewal holds the saved login and is about to write over it. */
    const duringWrite = (during: () => Promise<void>): void => {
      const overwrite = fileStore.overwriteExisting.bind(fileStore);
      vi.spyOn(fileStore, 'overwriteExisting').mockImplementationOnce(async (...args) => {
        await during();
        return overwrite(...args);
      });
    };

    beforeEach(async () => {
      await startWith(credential({ expiresAt: new Date(Date.now() + 60_000).toISOString() }));
      advance(45_000);
    });

    it.each([
      [
        'during the request',
        () => {
          fetchMock.mockImplementation(async () => {
            await removeFiles();
            return renewal();
          });
        },
      ],
      [
        'during the write',
        () => {
          fetchMock.mockImplementation(async () => renewal());
          duringWrite(removeFiles);
        },
      ],
    ])('does not recreate a login removed %s', async (_when, arrange) => {
      arrange();

      await monitor.check();

      expect(await files()).toEqual([]);
      expect(signedIn).toBe(false);
      expect(signOutCauses()).toEqual(['missing']);
    });

    it('keeps a separate sign-in saved during the request', async () => {
      fetchMock.mockImplementation(async () => {
        await otherProcess().store(KEY, otherLogin);
        return renewal();
      });

      await monitor.check();

      expect((await store.retrieve(KEY))?.refreshToken).toBe(otherLogin.refreshToken);
      expect(signedIn).toBe(true);
    });

    it('keeps a separate sign-in that starts during the write', async () => {
      fetchMock.mockImplementation(async () => renewal());
      let signIn: Promise<void> = Promise.resolve();
      duringWrite(async () => {
        signIn = otherProcess().store(KEY, otherLogin);
      });

      await monitor.check();
      await signIn;

      expect((await store.retrieve(KEY))?.refreshToken).toBe(otherLogin.refreshToken);
    });
  });

  it('clears after a separate login writes a new credential and retries the connection', async () => {
    await startWith(credential());
    await Promise.all((await files()).map((file) => fs.rm(file)));
    await monitor.check();
    connection = 'disconnected';

    const otherProcess = new CredentialStore(new EncryptedCredentialFileStore(directory));
    await otherProcess.store(KEY, credential());
    await monitor.check();

    expect(signedIn).toBe(true);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
