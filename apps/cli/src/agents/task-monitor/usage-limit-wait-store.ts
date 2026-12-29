import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ServerLogger } from '../../server/logger';

/**
 * One monitor's wait for a provider usage limit to reset. It is kept outside the strictly decoded
 * machine store on purpose: a CLI on an earlier release refuses to start when a saved machine holds
 * a state or field it does not know, and never reads this directory.
 */
export const usageLimitWaitRecordSchema = z
  .object({
    taskMonitorId: z.string().min(1),
    taskId: z.string().min(1),
    agentSessionId: z.string().min(1),
    runId: z.string().min(1),
    turnId: z.string().min(1),
    provider: z.enum(['claude', 'codex', 'opencode']),
    /** WAITING continues at continueAt; NO_RESET_TIME paused the monitor until the user resumes. */
    status: z.enum(['WAITING', 'NO_RESET_TIME']),
    continueAt: z.string().datetime().nullable(),
    /** Identity of the one "please continue" message, reused by every send so it lands once. */
    continueId: z.string().uuid(),
    /** SENDING means a send may have reached the platform; a restart resends with the same id. */
    progress: z.enum(['PENDING', 'SENDING']),
    stoppedAt: z.string().datetime(),
    recordedAt: z.string().datetime(),
  })
  .strict();

export type UsageLimitWaitRecord = z.infer<typeof usageLimitWaitRecordSchema>;

const FILE_SUFFIX = '.json';

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** One file per monitor, written atomically; an unreadable file never hides the others. */
export class UsageLimitWaitStore {
  public constructor(
    private readonly directory: string,
    private readonly logger: ServerLogger,
  ) {}

  public async listAll(): Promise<UsageLimitWaitRecord[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.directory);
    } catch (error) {
      if (isMissing(error)) {
        return [];
      }
      throw error;
    }

    const records = await Promise.all(
      names
        .filter((name) => name.endsWith(FILE_SUFFIX))
        .map((name) => this.readFile(path.join(this.directory, name))),
    );
    return records.filter((record) => record !== null);
  }

  public async save(record: UsageLimitWaitRecord): Promise<void> {
    const parsed = usageLimitWaitRecordSchema.parse(record);
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });

    const file = this.fileFor(parsed.taskMonitorId);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(parsed), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  public async remove(taskMonitorId: string): Promise<void> {
    await fs.rm(this.fileFor(taskMonitorId), { force: true });
  }

  private fileFor(taskMonitorId: string): string {
    return path.join(this.directory, `${encodeURIComponent(taskMonitorId)}${FILE_SUFFIX}`);
  }

  private async readFile(file: string): Promise<UsageLimitWaitRecord | null> {
    try {
      const parsed = usageLimitWaitRecordSchema.safeParse(
        JSON.parse(await fs.readFile(file, 'utf8')),
      );
      if (!parsed.success) {
        this.logger.error('task_monitor.usage_limit.record_invalid', {
          file,
          code: 'USAGE_LIMIT_WAIT_RECORD_INVALID',
          issues: parsed.error.issues.map(({ path: at, code }) => `${at.join('.')}:${code}`),
        });
        return null;
      }
      return parsed.data;
    } catch (error) {
      this.logger.error('task_monitor.usage_limit.record_unreadable', {
        file,
        code: 'USAGE_LIMIT_WAIT_RECORD_UNREADABLE',
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
