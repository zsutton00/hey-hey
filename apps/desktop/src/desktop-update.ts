import type { AutoUpdater } from 'electron';
import type { QuitOutcome } from './quit-checkpoint.ts';

function versionParts(value: string): number[] {
  if (!/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(value)) {
    throw new Error('Expected a desktop release version with three numeric components.');
  }
  return value.split('.').map(Number);
}

export function desktopUpdateUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Expected a public HTTPS desktop update feed URL.');
  }
  return url;
}

export function offeredDesktopUpdate(
  channel: URL,
  current: string,
  manifest: unknown,
): { version: string; feed: URL } | null {
  if (
    typeof manifest !== 'object' ||
    manifest === null ||
    !('currentRelease' in manifest) ||
    typeof manifest.currentRelease !== 'string'
  ) {
    throw new Error('The desktop update feed is missing its release version.');
  }

  const version = manifest.currentRelease;
  const installed = versionParts(current);
  const available = versionParts(version);
  const firstDifference = available.findIndex((part, i) => part !== installed[i]);
  if (firstDifference === -1 || available[firstDifference]! < installed[firstDifference]!) {
    return null;
  }

  return { version, feed: new URL(`releases-${version}.json`, channel) };
}

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

export function downloadDesktopUpdate(
  updater: Pick<AutoUpdater, 'once' | 'removeListener' | 'setFeedURL' | 'checkForUpdates'>,
  feed: URL,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      updater.removeListener('update-downloaded', downloaded);
      updater.removeListener('update-not-available', unavailable);
      updater.removeListener('error', failed);
    };
    const failed = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const unavailable = () =>
      failed(
        Object.assign(new Error('The offered update is no longer available.'), {
          code: 'RELEASE_MISMATCH',
        }),
      );
    const downloaded = () => {
      cleanup();
      resolve();
    };
    const timeout = setTimeout(() => {
      failed(
        Object.assign(new Error('The desktop update download timed out.'), {
          code: 'ETIMEDOUT',
        }),
      );
    }, timeoutMs);

    updater.once('update-downloaded', downloaded);
    updater.once('update-not-available', unavailable);
    updater.once('error', failed);
    try {
      updater.setFeedURL({ url: feed.href, serverType: 'json' });
      updater.checkForUpdates();
    } catch (error) {
      failed(error);
    }
  });
}

interface DesktopUpdateActions {
  check(): Promise<{ version: string; feed: URL } | null>;
  offer(version: string): Promise<boolean>;
  checkpoint(): Promise<QuitOutcome>;
  download(feed: URL): Promise<void>;
  install(): void;
  failed(error: unknown, workspaceStopped: boolean): void;
}

export class DesktopUpdate {
  private readonly actions: DesktopUpdateActions;
  private running: Promise<void> | undefined;

  constructor(actions: DesktopUpdateActions) {
    this.actions = actions;
  }

  get inProgress(): boolean {
    return this.running !== undefined;
  }

  run(): Promise<void> {
    this.running ??= this.apply().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async apply(): Promise<void> {
    let workspaceStopped = false;
    try {
      const update = await this.actions.check();
      if (!update || !(await this.actions.offer(update.version))) {
        return;
      }
      if ((await this.actions.checkpoint()) !== 'stopped') {
        return;
      }

      workspaceStopped = true;
      // Electron can stage an update as soon as download succeeds. Start it only
      // after consent and confirmed shutdown, even if the user quits separately.
      await this.actions.download(update.feed);
      this.actions.install();
    } catch (error) {
      this.actions.failed(error, workspaceStopped);
    }
  }
}
