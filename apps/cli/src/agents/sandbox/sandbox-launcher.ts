import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { linuxBubblewrapArguments } from './linux-bubblewrap';
import { macosSandboxProfile } from './macos-profile';
import { sandboxStartFailure, SandboxUnavailableError } from './sandbox-failure';
import type { SandboxWriteRules } from './write-rules';

const execFileAsync = promisify(execFile);
const START_TIMEOUT_MS = 10_000;
const EMPTY_SETTINGS = '{}\n';

const findBubblewrap = async (): Promise<string> => {
  for (const folder of ['/usr/bin', '/bin', '/usr/local/bin', '/run/current-system/sw/bin']) {
    const candidate = path.join(folder, 'bwrap');
    const found = await fs.access(candidate, fs.constants.X_OK).then(
      () => true,
      () => false,
    );
    if (found) {
      return candidate;
    }
  }
  throw new SandboxUnavailableError(
    'bubblewrap is not installed. Install the "bubblewrap" package and start the session again.',
  );
};

/** Runs commands under one set of write rules, using what the system provides. */
export class SandboxLauncher {
  private constructor(
    /** The sandbox program and its arguments; the command to run follows them. */
    public readonly argv: readonly [string, ...string[]],
    private readonly placeholders: readonly string[],
  ) {}

  /** `controlDirectory` must be a folder the rules keep read-only. */
  public static async create(
    rules: SandboxWriteRules,
    controlDirectory: string,
  ): Promise<SandboxLauncher> {
    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      throw new SandboxUnavailableError(`${process.platform} has no shared sandbox yet.`);
    }

    const bubblewrap = process.platform === 'linux' ? await findBubblewrap() : null;
    if (!rules.readOnly) {
      // Protecting a folder that is missing would not stop one being moved into its place.
      await Promise.all(
        rules.settingsFolders.map((folder) => fs.mkdir(folder, { recursive: true })),
      );
    }

    if (bubblewrap) {
      const placeholders = rules.readOnly ? [] : await holdMissingFiles(rules.protectedFiles);
      const launcher = new SandboxLauncher(
        [bubblewrap, ...(await linuxBubblewrapArguments(rules)), '--'],
        placeholders,
      );
      return launcher.started();
    }

    const profile = path.join(controlDirectory, `${rules.readOnly ? 'read-only' : 'session'}.sb`);
    await fs.writeFile(profile, macosSandboxProfile(rules), 'utf8');
    return new SandboxLauncher(['/usr/bin/sandbox-exec', '-f', profile], []).started();
  }

  /** Fails here, before a provider starts, rather than on the session's first command. */
  private async started(): Promise<this> {
    const [program, ...args] = this.argv;
    try {
      await execFileAsync(program, [...args, '/bin/sh', '-c', ':'], { timeout: START_TIMEOUT_MS });
      return this;
    } catch (error) {
      await this.dispose();
      const { stderr = '', message } = error as Error & { stderr?: string };
      throw new SandboxUnavailableError(
        sandboxStartFailure(stderr) ?? (stderr.trim() || message),
        error,
      );
    }
  }

  /** Removes the settings files Hey Hey added, unless someone has since filled them in. */
  public async dispose(): Promise<void> {
    for (const file of this.placeholders) {
      const content = await fs.readFile(file, 'utf8').catch(() => null);
      if (content === EMPTY_SETTINGS || content === '') {
        await fs.rm(file, { force: true });
      }
    }
  }
}

/** Bubblewrap cannot forbid a name that does not exist, so an empty settings file holds it. */
const holdMissingFiles = async (files: readonly string[]): Promise<string[]> => {
  const created: string[] = [];
  for (const file of files) {
    try {
      await fs.writeFile(file, file.endsWith('.json') ? EMPTY_SETTINGS : '', { flag: 'wx' });
      created.push(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
  }
  return created;
};
