import type { WorkItemTypeSectionDefinition } from '@hey-hey/contracts/api/models';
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

/** A short note telling an agent an image exists, e.g. `[Image: PNG, 840 KB]`. */
function describeImageForAgents(content: string): string {
  const validation = validateImageSectionContent(content);
  if (!validation.success) {
    return '[Image]';
  }
  const { mimeType, data } = JSON.parse(validation.canonicalContent) as {
    mimeType: string;
    data: string;
  };
  const bytes = Buffer.byteLength(data, 'base64');
  return `[Image: ${IMAGE_FORMAT_NAMES[mimeType]}, ${formatBytes(bytes)}]`;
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
      ? { ...section, content: describeImageForAgents(section.content) }
      : section,
  );
  return { ...updates, sections: noted };
}
