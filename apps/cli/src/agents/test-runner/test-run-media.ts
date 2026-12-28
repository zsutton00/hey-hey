import fs from 'node:fs/promises';
import path from 'node:path';
import type { TestReportMedia, TestReportMediaFile } from '@hey-hey/contracts/api/models';
import type { KeyPairStore } from '../../credentials';
import { NOOP_LOGGER, type ServerLogger } from '../../server/logger';
import { RunAttachmentStore } from '../../server/run-attachment-store';
import { readRunMediaType, runMediaTypeOfName } from '../../server/run-media';

interface KeptTestRunMedia {
  /** What the Test report references, or null when the run has nothing to show. */
  media: TestReportMedia | null;
  /** What the agent is told about files the report cannot show. */
  problems: string[];
}

const failureCode = (error: unknown): string =>
  error instanceof Error && 'code' in error ? String(error.code) : 'UNKNOWN';

/**
 * Keeps a Run's own copy of the video and screenshots its test runner saved, so a later run that
 * clears the runner's output folder leaves the report intact. No file can stop the report: one that
 * cannot be copied is named in it without a copy.
 */
export class TestRunMedia {
  public constructor(
    private readonly keyPairStore: Pick<KeyPairStore, 'loadCurrentMachineId'>,
    private readonly logger: ServerLogger = NOOP_LOGGER,
    private readonly store = new RunAttachmentStore(),
  ) {}

  public async keep(runId: string, paths: readonly string[]): Promise<KeptTestRunMedia> {
    if (paths.length === 0) {
      return { media: null, problems: [] };
    }

    const machineId = await this.loadMachineId(runId);
    if (!machineId) {
      return {
        media: null,
        problems: [
          'The media was not added to the report: this computer has no paired identity to show it from.',
        ],
      };
    }

    const files: TestReportMediaFile[] = [];
    const problems: string[] = [];
    for (const sourcePath of new Set(paths)) {
      const fileName = path.basename(sourcePath);
      const mediaType = runMediaTypeOfName(fileName);
      if (!mediaType) {
        this.logger.warn('test_runner.media.unsupported', { runId, fileName });
        problems.push(`${fileName} was left out: it is not a supported image or video.`);
        continue;
      }

      const mediaId = await this.copy(runId, sourcePath, fileName);
      if (!mediaId) {
        problems.push(
          `${fileName} could not be read as an image or video, so the report names it without showing it.`,
        );
      }
      files.push({ mediaId, fileName, mediaType });
    }

    this.logger.debug('test_runner.media.kept', {
      runId,
      kept: files.filter(({ mediaId }) => mediaId !== null).length,
      submitted: paths.length,
    });
    return { media: files.length > 0 ? { runId, machineId, files } : null, problems };
  }

  private async loadMachineId(runId: string): Promise<string | null> {
    try {
      const machineId = (await this.keyPairStore.loadCurrentMachineId())?.trim() || null;
      if (!machineId) {
        this.logger.warn('test_runner.media.machine_unpaired', { runId });
      }
      return machineId;
    } catch (error) {
      this.logger.warn('test_runner.media.machine_identity_failed', {
        runId,
        code: failureCode(error),
      });
      return null;
    }
  }

  private async copy(runId: string, sourcePath: string, fileName: string): Promise<string | null> {
    try {
      // Checked before opening: reading a pipe or device could wait forever.
      if (!(await fs.stat(sourcePath)).isFile() || !(await readRunMediaType(sourcePath))) {
        this.logger.warn('test_runner.media.not_media', { runId, fileName });
        return null;
      }
      return await this.store.copyIn(runId, sourcePath);
    } catch (error) {
      this.logger.warn('test_runner.media.copy_failed', {
        runId,
        fileName,
        code: failureCode(error),
      });
      return null;
    }
  }
}
