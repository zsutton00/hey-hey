import type { ServerLogger } from '../server/logger';
import type { PlatformWebSocketManager } from '../server/platform-ws';
import type { OAuthClient } from './oauth-client';
import { signedOutNotice } from './sign-in-instruction';
import type { SignedOutCause } from './types';

const CHECK_INTERVAL_MS = 3_000;
/** Catches a login that stopped decrypting without its files changing. */
const FULL_READ_INTERVAL_MS = 5 * 60 * 1000;

export interface LoginMonitorDependencies {
  oauthClient: OAuthClient;
  platformWebSocketManager: Pick<PlatformWebSocketManager, 'connect' | 'getConnectionState'>;
  signInInstruction: string;
  logger: ServerLogger;
}

/**
 * Notices a saved login that something outside this process removed, replaced or
 * broke. `OAuthClient` classifies it and tells its listeners; this owner decides
 * when to read, records each change once and reconnects after sign-in. It never
 * unpairs or closes a connection.
 */
export class LoginMonitor {
  private signedIn = true;
  private fingerprint: string | null = null;
  private lastReadAtMs: number | null = null;
  private unconfirmedUnreadable = false;
  private lastFailure: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private disposed = false;

  public constructor(private readonly dependencies: LoginMonitorDependencies) {}

  public start(): void {
    if (this.disposed || this.unsubscribe) return;
    this.unsubscribe = this.dependencies.oauthClient.onAuthChanged((token, cause) =>
      this.record(token !== null, cause),
    );
    this.schedule();
  }

  public dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.unsubscribe?.();
  }

  /** One check: compares the files, and reads the login only when there is a reason to. */
  public async check(): Promise<void> {
    const { oauthClient } = this.dependencies;
    let fingerprint = this.fingerprint;
    try {
      fingerprint = await oauthClient.getSavedLoginFingerprint();
    } catch (error) {
      this.reportFailure(error instanceof Error ? error.message : String(error));
    }

    const changed = fingerprint !== this.fingerprint;
    const now = Date.now();
    const lastReadAtMs = this.lastReadAtMs;
    const deadline = oauthClient.getLoginDeadline();
    const due =
      changed ||
      this.unconfirmedUnreadable ||
      lastReadAtMs === null ||
      now - lastReadAtMs >= FULL_READ_INTERVAL_MS ||
      // A passed deadline triggers one read; later retries wait for the interval.
      (deadline !== null && now >= deadline && lastReadAtMs < deadline);
    if (!due || this.disposed) return;

    // Writes are not atomic: report unreadable only once the same files fail twice.
    const confirming = this.unconfirmedUnreadable && !changed;
    this.fingerprint = fingerprint;
    this.lastReadAtMs = now;
    const result = await oauthClient.getAccessToken({ announceUnreadable: confirming });

    this.unconfirmedUnreadable =
      !confirming && !result.success && result.signedOutCause === 'unreadable';
    if (result.success || result.signedOutCause) {
      this.lastFailure = null;
    } else {
      this.reportFailure(result.error);
    }
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      void this.check()
        .catch((error: unknown) => {
          this.reportFailure(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          if (!this.disposed) this.schedule();
        });
    }, CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  /** A repeating failure is logged once until it changes or a check succeeds. */
  private reportFailure(error: string): void {
    if (this.lastFailure === error) return;
    this.lastFailure = error;
    this.dependencies.logger.warn('auth.login_monitor.check_failed', { error });
  }

  private record(signedIn: boolean, cause: SignedOutCause | undefined): void {
    if (this.signedIn === signedIn) return;
    this.signedIn = signedIn;

    const { logger, platformWebSocketManager, signInInstruction } = this.dependencies;
    if (!signedIn) {
      logger.warn('auth.account.signed_out', {
        cause,
        notice: signedOutNotice(signInInstruction),
      });
      return;
    }

    logger.info('auth.account.signed_in');
    if (platformWebSocketManager.getConnectionState() === 'disconnected') {
      platformWebSocketManager.connect();
    }
  }
}
