/**
 * An agent cannot type image data into a tool call, so it names an image file
 * or a Run attachment as section content and this swaps in the image before the
 * call leaves the machine. Bytes never reach tool text or logs.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ImageFileSource, ImageSectionContent } from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../../server/logger';
import {
  MAX_RUN_ATTACHMENT_BYTES,
  type RunAttachmentStore,
} from '../../../server/run-attachment-store';
import type { JsonObject, JsonValue } from '../session';
import { shrinkImage, type ImageMimeType } from './shrink-image';

const IMAGE_SECTION_MAX_BYTES = 1_000_000;

const FORMAT_NAMES: Record<ImageMimeType, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
};

const imageFileSourceSchema: z.ZodType<ImageFileSource> = z.union([
  z.object({ path: z.string().min(1) }).strict(),
  z.object({ attachmentId: z.string().uuid() }).strict(),
]);

type ImageFileErrorCode =
  | 'invalid_reference'
  | 'relative_path'
  | 'missing'
  | 'not_a_file'
  | 'unreadable'
  | 'too_large_to_read'
  | 'unsupported_type'
  | 'unknown_attachment'
  | 'cannot_shrink';

const ERROR_MESSAGES: Record<ImageFileErrorCode, string> = {
  invalid_reference:
    'imageFile takes exactly one of "path" (an absolute file path) or "attachmentId".',
  relative_path: 'The image path must be absolute.',
  missing: 'No file exists at that path.',
  not_a_file: 'That path is not a regular file.',
  unreadable: 'The file could not be read.',
  too_large_to_read: `The file is over the ${String(MAX_RUN_ATTACHMENT_BYTES / (1024 * 1024))} MiB limit for reading an image.`,
  unsupported_type: 'The file is not a PNG, JPEG, or WebP image.',
  unknown_attachment: 'No file with that attachment ID is attached to this session.',
  cannot_shrink: 'The image could not be shrunk under 1 MB. Use a smaller or simpler image.',
};

class ImageFileError extends Error {
  constructor(
    readonly code: ImageFileErrorCode,
    readonly detail: { sizeBytes?: number; reason?: string; section?: string } = {},
  ) {
    super(ERROR_MESSAGES[code]);
    this.name = 'ImageFileError';
  }
}

export interface ImageFileContext {
  runId: string;
  turnId: string;
  toolName: string;
  attachments: RunAttachmentStore | undefined;
  /** A local install stores images unchanged instead of shrinking them. */
  keepAsSupplied: boolean;
  logger: ServerLogger | undefined;
}

export type ImageFileResolution =
  | { status: 'resolved'; args: JsonValue; notices: string[] }
  | { status: 'rejected'; message: string };

const isJsonObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isImageReference = (value: JsonValue): value is { imageFile: JsonValue } =>
  isJsonObject(value) && Object.keys(value).length === 1 && value['imageFile'] !== undefined;

/** Models sometimes send `sections` or a section's content as JSON text. */
const parseJsonText = (value: string): JsonValue | undefined => {
  if (!value.includes('"imageFile"')) {
    return undefined;
  }
  try {
    return JSON.parse(value) as JsonValue;
  } catch {
    return undefined;
  }
};

const sniffMimeType = (bytes: Buffer): ImageMimeType | null => {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
};

const formatBytes = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1_000)))} KB`;

const errorCodeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown';

const readFileError = (error: unknown): ImageFileError => {
  const reason = errorCodeOf(error);
  return new ImageFileError(
    reason === 'ENOENT' || reason === 'ENOTDIR' ? 'missing' : 'unreadable',
    {
      reason,
    },
  );
};

const readImageFile = async (filePath: string): Promise<Buffer> => {
  if (!path.isAbsolute(filePath)) {
    throw new ImageFileError('relative_path');
  }
  const stats = await fs.stat(filePath).catch((error: unknown) => {
    throw readFileError(error);
  });
  if (!stats.isFile()) {
    throw new ImageFileError('not_a_file');
  }
  if (stats.size > MAX_RUN_ATTACHMENT_BYTES) {
    throw new ImageFileError('too_large_to_read', { sizeBytes: stats.size });
  }
  return fs.readFile(filePath).catch((error: unknown) => {
    throw readFileError(error);
  });
};

const attachmentPath = async (attachmentId: string, context: ImageFileContext): Promise<string> => {
  const filePath = await context.attachments
    ?.findById(context.runId, attachmentId)
    .catch((error: unknown) => {
      throw new ImageFileError('unreadable', { reason: errorCodeOf(error) });
    });
  if (!filePath) {
    throw new ImageFileError('unknown_attachment');
  }
  return filePath;
};

const encodeImage = async (
  bytes: Buffer,
  keepAsSupplied: boolean,
): Promise<{ content: ImageSectionContent; resized?: string; large?: string }> => {
  const mimeType = sniffMimeType(bytes);
  if (!mimeType) {
    throw new ImageFileError('unsupported_type', { sizeBytes: bytes.length });
  }
  const isLarge = bytes.length > IMAGE_SECTION_MAX_BYTES;
  if (!isLarge || keepAsSupplied) {
    return {
      content: { mimeType, data: bytes.toString('base64') },
      ...(isLarge ? { large: formatBytes(bytes.length) } : {}),
    };
  }
  const shrunk = await shrinkImage(bytes, mimeType, IMAGE_SECTION_MAX_BYTES).catch(
    (error: unknown) => {
      throw new ImageFileError('cannot_shrink', {
        sizeBytes: bytes.length,
        reason: error instanceof Error ? error.message : String(error),
      });
    },
  );
  if (!shrunk) {
    throw new ImageFileError('cannot_shrink', {
      sizeBytes: bytes.length,
      reason: 'attempts_exhausted',
    });
  }
  return {
    content: {
      mimeType: 'image/webp',
      data: Buffer.from(shrunk).toString('base64'),
      resizedFrom: { mimeType, bytes: bytes.length },
    },
    resized: `resized from ${formatBytes(bytes.length)} ${FORMAT_NAMES[mimeType]} to ${formatBytes(shrunk.length)} WebP`,
  };
};

/** Walks one call's arguments, replacing every image reference used as section content. */
class ImageFileWalk {
  readonly notices: string[] = [];

  constructor(private readonly context: ImageFileContext) {}

  async visit(value: JsonValue): Promise<JsonValue> {
    if (Array.isArray(value)) {
      const entries: JsonValue[] = [];
      for (const entry of value) {
        entries.push(await this.visit(entry));
      }
      return entries;
    }
    if (!isJsonObject(value)) {
      return value;
    }
    const result: JsonObject = {};
    for (const [key, child] of Object.entries(value)) {
      const parsed =
        (key === 'content' || key === 'sections') && typeof child === 'string'
          ? parseJsonText(child)
          : undefined;
      const candidate = parsed ?? child;
      if (key === 'content' && isImageReference(candidate)) {
        result[key] = await this.replace(candidate.imageFile, value['key']);
      } else if (key === 'sections' && parsed !== undefined) {
        result[key] = await this.visit(parsed);
      } else {
        result[key] = await this.visit(child);
      }
    }
    return result;
  }

  private async replace(
    reference: JsonValue,
    sectionKey: JsonValue | undefined,
  ): Promise<JsonValue> {
    const section = typeof sectionKey === 'string' ? `section "${sectionKey}"` : 'a section';
    const source = imageFileSourceSchema.safeParse(reference);
    const { runId, turnId, toolName, logger } = this.context;
    const logSource = source.success ? source.data : undefined;
    try {
      if (!source.success) {
        throw new ImageFileError('invalid_reference');
      }
      const filePath =
        source.data.path ?? (await attachmentPath(source.data.attachmentId ?? '', this.context));
      const { content, resized, large } = await encodeImage(
        await readImageFile(filePath),
        this.context.keepAsSupplied,
      );
      if (resized) {
        this.notices.push(`The image in ${section} was ${resized} to fit the 1 MB limit.`);
      }
      if (large) {
        this.notices.push(`The image in ${section} is large (${large}) and was kept at full size.`);
      }
      logger?.debug('local.image_file.resolved', {
        runId,
        turnId,
        toolName,
        source: logSource,
        mimeType: content.mimeType,
        resized: Boolean(resized),
      });
      return { ...content };
    } catch (error) {
      if (!(error instanceof ImageFileError)) {
        throw error;
      }
      logger?.warn('local.image_file.rejected', {
        runId,
        turnId,
        toolName,
        code: error.code,
        source: logSource,
        ...error.detail,
      });
      throw new ImageFileError(error.code, { section });
    }
  }
}

/**
 * Repeats each image notice to the agent on a successful proposal. The field
 * is declared as `imageNotices` on the proposal tools' outputs.
 */
export const withImageNotices = (result: JsonValue, notices: readonly string[]): JsonValue => {
  if (notices.length === 0 || !isJsonObject(result) || result['isError'] === true) {
    return result;
  }
  const annotate = (payload: JsonValue): JsonObject | null =>
    isJsonObject(payload) &&
    payload['status'] !== 'needs_revision' &&
    payload['status'] !== 'invalid_change_set'
      ? { ...payload, imageNotices: [...notices] }
      : null;

  const content = Array.isArray(result['content']) ? result['content'] : [];
  const annotated = content.map((block) => {
    if (!isJsonObject(block) || typeof block['text'] !== 'string') {
      return block;
    }
    let payload: JsonValue;
    try {
      payload = JSON.parse(block['text']) as JsonValue;
    } catch {
      return block;
    }
    const noted = annotate(payload);
    return noted ? { ...block, text: JSON.stringify(noted) } : block;
  });
  const structured = annotate(result['structuredContent'] ?? null);
  return {
    ...result,
    content: annotated,
    ...(structured ? { structuredContent: structured } : {}),
  };
};

export const resolveImageFiles = async (
  args: JsonValue,
  context: ImageFileContext,
): Promise<ImageFileResolution> => {
  const walk = new ImageFileWalk(context);
  try {
    const resolved = await walk.visit(args);
    return { status: 'resolved', args: resolved, notices: walk.notices };
  } catch (error) {
    if (!(error instanceof ImageFileError)) {
      throw error;
    }
    return {
      status: 'rejected',
      message: `Nothing was proposed. Image for ${error.detail.section ?? 'a section'}: ${error.message}`,
    };
  }
};
