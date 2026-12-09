import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { resolveBaseDir } from '../session/paths';

const OPTIONS_VERSION = 1;
const OPTIONS_FILENAME = 'options.json';
/**
 * Present once this build has saved the options file. Intent-first became on by default
 * in that build; before it, changing any option also saved Intent-first as off, so an off
 * saved without this marker is read as on. Kept outside the options file because older
 * builds reject a file with a field they do not know.
 */
const INTENT_FIRST_DEFAULT_ON_MARKER_FILENAME = 'options.intent-first-default-on';

const persistedMachineOptionsSchema = z
  .object({
    version: z.literal(OPTIONS_VERSION),
    intentFirst: z.boolean(),
    // Files written before this option existed lack the field; they read as enabled.
    remoteToolCallViewing: z.boolean().default(true),
    heyHeyContextReminder: z.boolean().default(false),
    // Files written before this option existed lack the field; they read as off.
    preciseFileChangeTracking: z.boolean().default(false),
    jevEnabled: z.boolean().optional(),
    // The name this option was saved under while it only gated the parent feature filter.
    jevParentFeatureFilter: z.boolean().optional(),
  })
  .strict();

export interface MachineOptions {
  intentFirst: boolean;
  remoteToolCallViewing: boolean;
  heyHeyContextReminder: boolean;
  preciseFileChangeTracking: boolean;
  jevEnabled: boolean;
}

const DEFAULT_MACHINE_OPTIONS: MachineOptions = {
  intentFirst: true,
  remoteToolCallViewing: true,
  heyHeyContextReminder: false,
  preciseFileChangeTracking: false,
  jevEnabled: true,
};

/** Owns the durable, per-machine options file; later options become fields of the same file. */
export class MachineOptionsStore {
  private readonly filePath: string;
  private readonly intentFirstMarkerPath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  public constructor(options: { filePath?: string } = {}) {
    this.filePath = options.filePath ?? path.join(resolveBaseDir(), OPTIONS_FILENAME);
    this.intentFirstMarkerPath = path.join(
      path.dirname(this.filePath),
      INTENT_FIRST_DEFAULT_ON_MARKER_FILENAME,
    );
  }

  /**
   * A missing file reads as the defaults; an invalid file throws. Intent-first saved as off
   * before this build reads as on; never writes, so an unreadable file is left as it is.
   */
  public async read(): Promise<MachineOptions> {
    let contents: string;
    try {
      contents = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return DEFAULT_MACHINE_OPTIONS;
      }
      throw error;
    }
    const parsed = persistedMachineOptionsSchema.parse(JSON.parse(contents));
    const intentFirst = parsed.intentFirst || !(await this.hasSavedSinceIntentFirstDefaultOn());

    return {
      intentFirst,
      remoteToolCallViewing: parsed.remoteToolCallViewing,
      heyHeyContextReminder: parsed.heyHeyContextReminder,
      preciseFileChangeTracking: parsed.preciseFileChangeTracking,
      jevEnabled: parsed.jevEnabled ?? parsed.jevParentFeatureFilter ?? true,
    };
  }

  /** Applies a partial change to the saved options inside the write queue, so changing one option never overwrites another. */
  public async update(patch: Partial<MachineOptions>): Promise<MachineOptions> {
    const operation = this.writeQueue.then(async () => {
      const next = { ...(await this.read()), ...patch };
      await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const temporaryPath = `${this.filePath}.tmp`;
      await fs.writeFile(
        temporaryPath,
        JSON.stringify({ version: OPTIONS_VERSION, ...next }, null, 2),
        { encoding: 'utf8', mode: 0o600 },
      );
      await fs.rename(temporaryPath, this.filePath);
      // Written after the options so a failed save cannot make a pre-update off count as chosen.
      await fs.writeFile(this.intentFirstMarkerPath, '', { encoding: 'utf8', mode: 0o600 });
      return next;
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async hasSavedSinceIntentFirstDefaultOn(): Promise<boolean> {
    try {
      await fs.access(this.intentFirstMarkerPath);
      return true;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return false;
      }
      throw error;
    }
  }

  /** The single reader the remote tool-call read calls on every request. */
  public async isRemoteToolCallViewingEnabled(): Promise<boolean> {
    return (await this.read()).remoteToolCallViewing;
  }

  /** Read on every Project Assistant prepare so a change applies to the next Turn. */
  public async isJevEnabled(): Promise<boolean> {
    return (await this.read()).jevEnabled;
  }

  /** Read for every turn so an Options change applies without restarting the CLI. */
  public async isHeyHeyContextReminderEnabled(): Promise<boolean> {
    return (await this.read()).heyHeyContextReminder;
  }

  /** Read when a Run's provider runner is created, so a change applies to sessions started afterward. */
  public async isPreciseFileChangeTrackingEnabled(): Promise<boolean> {
    return (await this.read()).preciseFileChangeTracking;
  }
}
