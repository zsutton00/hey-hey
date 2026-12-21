import type {
  FutureRevisionBaseline,
  FutureRevisionResponse,
  WorkItemTypeSectionDefinition,
} from '@hey-hey/contracts/api/models';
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

/**
 * Proposal updates carry section content as submitted. Swaps image content for
 * the same note agents see on the item, so proposal previews and diffs never
 * hold image bytes. Removals (empty content) pass through unchanged.
 */
export function withAgentUpdateSectionText<TUpdates>(
  updates: TUpdates,
  definitions: readonly WorkItemTypeSectionDefinition[],
): TUpdates {
  if (typeof updates !== 'object' || updates === null) {
    return updates;
  }
  const sections = (updates as { sections?: unknown }).sections;
  if (!Array.isArray(sections)) {
    return updates;
  }
  const imageKeys = new Set(
    definitions
      .filter((definition) => isImageSectionDefinition(definition))
      .map((definition) => definition.key),
  );
  if (imageKeys.size === 0) {
    return updates;
  }
  const noted = sections.map((section: { key?: unknown; content?: unknown }) =>
    imageKeys.has(String(section?.key)) &&
    typeof section.content === 'string' &&
    section.content.trim()
      ? {
          ...section,
          content: describeImageForAgents(String(section.key), section.content),
        }
      : section,
  );
  return { ...updates, sections: noted };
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
