import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ServerLogger } from '../../server/logger';
import type { RunLifecycleEvents } from '../../server/run-lifecycle-events';
import type { JsonObject, JsonValue } from './session';

export const SECTION_ASSET_TOOL = 'get_section_asset';

const SECTION_ASSETS_DIRECTORY = 'section-assets';

const FILE_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const;

const isSafeRunId = (runId: string): boolean => /^[A-Za-z0-9_-]+$/.test(runId);

/** The private directory holding one Run's section asset copies. */
export const sectionAssetRunDirectory = (baseDir: string, runId: string): string =>
  path.join(baseDir, SECTION_ASSETS_DIRECTORY, runId);

/** Whether a path lies inside the Run's own section asset directory. */
export const isRunSectionAssetPath = (
  baseDir: string,
  runId: string,
  candidate: string,
): boolean => {
  const relative = path.relative(sectionAssetRunDirectory(baseDir, runId), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** The API's success shape: one image block plus a metadata text block. */
const upstreamResultSchema = z.object({
  content: z.array(
    z.discriminatedUnion('type', [
      z.object({
        type: z.literal('image'),
        data: z.string().min(1),
        mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
      }),
      z.object({ type: z.literal('text'), text: z.string() }),
    ]),
  ),
});

const metadataSchema = z.object({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  sizeBytes: z.number().int().positive(),
});

type SectionAssetOutcome =
  | 'written'
  | 'unexpected_shape'
  | 'invalid_image_data'
  | 'size_mismatch'
  | 'write_failed';

export interface SectionAssetRequest {
  runId: string;
  turnId: string;
  arguments: JsonValue | undefined;
}

const readAssetArguments = (
  value: unknown,
): { workItemId: string | null; sectionKey: string | null } => {
  const parsed = z
    .object({ workItemId: z.string(), sectionKey: z.string() })
    .partial()
    .safeParse(value);
  return {
    workItemId: parsed.success ? (parsed.data.workItemId ?? null) : null,
    sectionKey: parsed.success ? (parsed.data.sectionKey ?? null) : null,
  };
};

const errorResult = (text: string): JsonObject => ({
  isError: true,
  content: [{ type: 'text', text }],
});

/**
 * Owns the private copies `get_section_asset` hands to agents. Each Run gets
 * its own `section-assets/<runId>` directory (0700) and each request a new
 * file (0600), so a replaced or removed image is always reflected. Copies are
 * removed when the Run goes idle, is removed or finishes, and any left by a
 * crash are cleared when the CLI starts. Bytes and paths never reach logs.
 */
export class SectionAssetStore {
  private readonly root: string;
  private readonly startupClear: Promise<void>;
  private readonly unsubscribers: Array<() => void> = [];

  public constructor(
    private readonly baseDir: string,
    private readonly logger: ServerLogger,
  ) {
    this.root = path.join(baseDir, SECTION_ASSETS_DIRECTORY);
    // No Run is live while the CLI starts, so everything here is left over.
    this.startupClear = this.clearLeftovers();
  }

  public subscribe(lifecycle: RunLifecycleEvents): void {
    this.unsubscribers.push(
      lifecycle.onRunRemoved((runId, cause) => void this.removeRun(runId, `removed_${cause}`)),
      lifecycle.onRunFinished((runId) => void this.removeRun(runId, 'finished')),
    );
  }

  public dispose(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      unsubscribe();
    }
  }

  /**
   * Turns the API's image result into a private file and returns only its
   * location, type and size. Anything other than the expected success shape
   * becomes a safe error and writes nothing.
   */
  public async materialize(
    request: SectionAssetRequest,
    upstreamResult: JsonValue,
  ): Promise<JsonObject> {
    const { workItemId, sectionKey } = readAssetArguments(request.arguments);
    const logFields = { runId: request.runId, turnId: request.turnId, workItemId, sectionKey };
    const reject = (outcome: SectionAssetOutcome, extra: Record<string, unknown> = {}) => {
      this.logger.warn('local.section_asset.rejected', { ...logFields, outcome, ...extra });
      return errorResult(
        outcome === 'write_failed'
          ? 'The image could not be saved to a local file. Try again.'
          : 'The image could not be read from Hey Hey. Try again.',
      );
    };

    const parsed = upstreamResultSchema.safeParse(upstreamResult);
    if (!parsed.success || !isSafeRunId(request.runId)) {
      return reject('unexpected_shape');
    }
    const images = parsed.data.content.filter((block) => block.type === 'image');
    const metadataBlocks = parsed.data.content.flatMap((block) => {
      if (block.type !== 'text') {
        return [];
      }
      try {
        const metadata = metadataSchema.safeParse(JSON.parse(block.text));
        return metadata.success ? [metadata.data] : [];
      } catch {
        return [];
      }
    });
    const image = images.length === 1 ? images[0] : undefined;
    const metadata = metadataBlocks.length === 1 ? metadataBlocks[0] : undefined;
    if (image?.type !== 'image' || !metadata || metadata.mimeType !== image.mimeType) {
      return reject('unexpected_shape');
    }

    const bytes = Buffer.from(image.data, 'base64');
    if (bytes.toString('base64') !== image.data) {
      return reject('invalid_image_data', { mimeType: image.mimeType });
    }
    if (bytes.length !== metadata.sizeBytes) {
      return reject('size_mismatch', {
        mimeType: image.mimeType,
        sizeBytes: bytes.length,
        reportedSizeBytes: metadata.sizeBytes,
      });
    }

    await this.startupClear;
    const directory = sectionAssetRunDirectory(this.baseDir, request.runId);
    const filePath = path.join(directory, `${randomUUID()}.${FILE_EXTENSIONS[image.mimeType]}`);
    try {
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.writeFile(filePath, bytes, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      return reject('write_failed', { errorCode: readErrorCode(error) });
    }

    this.logger.debug('local.section_asset.written', {
      ...logFields,
      outcome: 'written' satisfies SectionAssetOutcome,
      mimeType: image.mimeType,
      sizeBytes: bytes.length,
    });
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            path: filePath,
            mimeType: image.mimeType,
            sizeBytes: bytes.length,
          }),
        },
      ],
    };
  }

  /** Deletes one Run's copies; other Runs' files are untouched. */
  public async removeRun(runId: string, reason: string): Promise<void> {
    if (!isSafeRunId(runId)) {
      return;
    }
    try {
      await fs.rm(sectionAssetRunDirectory(this.baseDir, runId), {
        recursive: true,
        force: true,
      });
      this.logger.debug('local.section_asset.run_cleared', { runId, reason });
    } catch (error) {
      this.logger.warn('local.section_asset.run_clear_failed', {
        runId,
        reason,
        errorCode: readErrorCode(error),
      });
    }
  }

  private async clearLeftovers(): Promise<void> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.root);
    } catch (error) {
      if (readErrorCode(error) !== 'ENOENT') {
        this.logger.warn('local.section_asset.startup_clear_failed', {
          errorCode: readErrorCode(error),
        });
      }
      return;
    }
    // One entry at a time, so one unreadable directory does not keep the rest.
    for (const entry of entries) {
      try {
        await fs.rm(path.join(this.root, entry), { recursive: true, force: true });
      } catch (error) {
        this.logger.warn('local.section_asset.startup_clear_entry_failed', {
          entry,
          errorCode: readErrorCode(error),
        });
      }
    }
    this.logger.debug('local.section_asset.startup_cleared', { entryCount: entries.length });
  }
}

const readErrorCode = (error: unknown): string =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown';
