import type {
  MaterializedWorkItemSection,
  WorkItemTypeDefinitionDto,
  WorkItemTypeSectionDefinition,
} from '@hey-hey/contracts/api/models';
import { z } from 'zod';

const IMAGE_SECTION_SCHEMA_REF = '#/components/schemas/ImageSectionContent';

const IMAGE_FORMAT_NAMES = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
} as const;

const storedImageSchema = z.object({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  data: z.string().min(1),
});

/**
 * Image sections are recognised by the project's resolved section definition,
 * never by content or type key. Mirrors the API's agent-section-text helper.
 */
const isImageSectionDefinition = (definition: WorkItemTypeSectionDefinition): boolean =>
  definition.kind === 'json' && definition.schemaRef === IMAGE_SECTION_SCHEMA_REF;

const formatBytes = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1_000))} KB`;

/**
 * A short note telling an agent an image exists and which section holds it,
 * e.g. `[Image section "concept_art": PNG, 840 KB]`.
 */
const describeImageForAgents = (sectionKey: string, content: string): string => {
  const unreadable = `[Image section "${sectionKey}"]`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return unreadable;
  }
  const image = storedImageSchema.safeParse(parsed);
  if (!image.success) {
    return unreadable;
  }
  const bytes = Buffer.byteLength(image.data.data, 'base64');
  return `[Image section "${sectionKey}": ${IMAGE_FORMAT_NAMES[image.data.mimeType]}, ${formatBytes(bytes)}]`;
};

/**
 * Replaces stored image bytes with a short note before a work item's sections
 * reach a prompt. Every other section passes through unchanged.
 */
export const withAgentSectionText = (
  sections: readonly MaterializedWorkItemSection[],
  definition: Pick<WorkItemTypeDefinitionDto, 'sections'> | undefined,
): MaterializedWorkItemSection[] => {
  const imageKeys = new Set(
    (definition?.sections ?? []).filter(isImageSectionDefinition).map(({ key }) => key),
  );
  return sections.map((section) =>
    imageKeys.has(section.key) && section.materializedMarkdown.trim()
      ? {
          ...section,
          materializedMarkdown: describeImageForAgents(section.key, section.materializedMarkdown),
        }
      : section,
  );
};
