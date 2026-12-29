import type {
  FutureRevisionBaseline,
  FutureRevisionResponse,
  WorkItemTypeSectionDefinition,
} from '@hey-hey/contracts/api/models';
import { cloneDeep, isPlainObject } from 'lodash';
import {
  IMAGE_SECTION_CONTENT_SCHEMA_REF,
  validateImageSectionContent,
} from './image-section-content.validator';

const IMAGE_FORMAT_NAMES: Record<string, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
};

/**
 * Image sections are recognised by the project's resolved section definition
 * (json kind plus the registered schemaRef), never by content or type key.
 */
export function isImageSectionDefinition(
  definition:
    | Pick<WorkItemTypeSectionDefinition, 'kind' | 'schemaRef'>
    | undefined,
): boolean {
  return (
    definition?.kind === 'json' &&
    definition.schemaRef === IMAGE_SECTION_CONTENT_SCHEMA_REF
  );
}

const formatBytes = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1_000))} KB`;

/**
 * A short note telling an agent an image exists and which section holds it,
 * e.g. `[Image section "concept_art": PNG, 840 KB]`.
 */
function describeImageForAgents(sectionKey: string, content: string): string {
  const validation = validateImageSectionContent(content);
  if (!validation.success) {
    return `[Image section "${sectionKey}"]`;
  }
  const { mimeType, data } = JSON.parse(validation.canonicalContent) as {
    mimeType: string;
    data: string;
  };
  const bytes = Buffer.byteLength(data, 'base64');
  return `[Image section "${sectionKey}": ${IMAGE_FORMAT_NAMES[mimeType]}, ${formatBytes(bytes)}]`;
}

/**
 * Replaces stored image bytes with a short note before sections reach agent
 * context. Every other section passes through unchanged. The note is only a
 * read projection; it is never stored.
 */
export function withAgentSectionText<
  TSection extends { key: string; materializedMarkdown: string | null },
>(
  sections: readonly TSection[],
  definitions: readonly WorkItemTypeSectionDefinition[],
): TSection[] {
  const imageKeys = new Set(
    definitions
      .filter((definition) => isImageSectionDefinition(definition))
      .map((definition) => definition.key),
  );
  return sections.map((section) =>
    imageKeys.has(section.key) && section.materializedMarkdown?.trim()
      ? {
          ...section,
          materializedMarkdown: describeImageForAgents(
            section.key,
            section.materializedMarkdown,
          ),
        }
      : section,
  );
}

interface ImageValue {
  mimeType: string;
  data: string;
}

/**
 * Recognises an image by its exact shape, object or JSON text. Deliberately
 * ignores size limits and definitions: anything image-shaped stays out of
 * agent text.
 */
function readImageValue(value: unknown): ImageValue | null {
  let candidate = value;
  if (typeof value === 'string') {
    if (!value.startsWith('{') || !value.includes('"mimeType"')) return null;
    try {
      candidate = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(candidate)) return null;
  const { mimeType, data, resizedFrom, ...rest } = candidate as Record<
    string,
    unknown
  >;
  return Object.keys(rest).length === 0 &&
    typeof mimeType === 'string' &&
    Object.hasOwn(IMAGE_FORMAT_NAMES, mimeType) &&
    typeof data === 'string' &&
    data.length > 0
    ? { mimeType, data }
    : null;
}

function imageNote(image: ImageValue, sectionKey: unknown): string {
  const label = typeof sectionKey === 'string' ? ` "${sectionKey}"` : '';
  const bytes = Buffer.byteLength(image.data, 'base64');
  return `[Image section${label}: ${IMAGE_FORMAT_NAMES[image.mimeType]}, ${formatBytes(bytes)}]`;
}

/**
 * Swaps every image inside proposal content for a short note before it reaches
 * an agent: section patches, change-set operations, group snapshots and future
 * revisions, for any work-item type.
 */
export function withoutImageData<T>(value: T): T;
export function withoutImageData(
  value: unknown,
  sectionKey?: unknown,
): unknown {
  const image = readImageValue(value);
  if (image) return imageNote(image, sectionKey);
  if (Array.isArray(value))
    return value.map((entry) => withoutImageData(entry));
  if (!isPlainObject(value)) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(record).map(([name, child]) => {
      const note = name === 'content' ? readImageValue(child) : null;
      return [
        name,
        note ? imageNote(note, record.key) : withoutImageData(child),
      ];
    }),
  );
}

const isImageNote = (value: unknown): value is string =>
  typeof value === 'string' && /^\[Image section[^\]]*\]$/.test(value);

/** Visits every section-like object, naming it by its owner and section key. */
function visitSections(
  value: unknown,
  visit: (id: string, section: Record<string, unknown>) => void,
  owner = '',
): void {
  if (Array.isArray(value)) {
    value.forEach((entry) => visitSections(entry, visit, owner));
    return;
  }
  if (!isPlainObject(value)) return;
  const record = value as Record<string, unknown>;
  const identity = record.ref ?? record.tempId;
  const ownedBy = identity === undefined ? owner : JSON.stringify(identity);
  if (typeof record.key === 'string' && 'content' in record) {
    visit(`${ownedBy}/${record.key}`, record);
  }
  Object.values(record).forEach((child) =>
    visitSections(child, visit, ownedBy),
  );
}

/**
 * An agent revising a proposal sends back the note it was shown in place of an
 * image. Restores the image the proposal already holds for that section.
 */
export function keepNotedImages<T>(updates: T, previous: unknown): T {
  const images = new Map<string, unknown>();
  visitSections(previous, (id, section) => {
    if (readImageValue(section.content)) images.set(id, section.content);
  });
  const restored = cloneDeep(updates);
  visitSections(restored, (id, section) => {
    if (isImageNote(section.content) && images.has(id)) {
      section.content = images.get(id);
    }
  });
  return restored;
}

type FutureContent = FutureRevisionResponse['result'];

/**
 * A future revision carries complete item content in its result, baseline and
 * every reviewed history entry. Swaps image sections in each for the agent
 * note, so a future read never puts image bytes into agent text. Graph
 * projections for other items are left as stored.
 */
export function withAgentFutureRevisionText(
  future: FutureRevisionResponse,
  definitions: readonly WorkItemTypeSectionDefinition[],
): FutureRevisionResponse {
  const noted = <TContent extends FutureContent>(
    content: TContent,
  ): TContent => ({
    ...content,
    sections: withAgentSectionText(content.sections ?? [], definitions),
  });
  const notedBaseline = (
    baseline: FutureRevisionBaseline,
  ): FutureRevisionBaseline => ({
    ...baseline,
    content: noted(baseline.content),
  });

  return {
    ...future,
    result: noted(future.result),
    baseline: notedBaseline(future.baseline),
    history: future.history.map((entry) =>
      entry.mutation.operation === 'REVISE'
        ? {
            ...entry,
            mutation: {
              ...entry.mutation,
              result: noted(entry.mutation.result),
              baseline: notedBaseline(entry.mutation.baseline),
            },
          }
        : entry,
    ),
  };
}
