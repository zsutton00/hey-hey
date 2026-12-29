import { Injectable, Logger } from '@nestjs/common';
import { Tool, Context } from '@rekog/mcp-nest';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Request } from 'express';
import type { ImageSectionContent } from '@hey-hey/contracts/api/models';
import { TaskService } from '../../services/tasks/task.service';
import { WorkItemTypeRegistryService } from '../../services/tasks/work-item-type-registry.service';
import { isImageSectionDefinition } from '../../services/tasks/agent-section-text';
import { validateImageSectionContent } from '../../services/tasks/image-section-content.validator';
import type { TaskId } from '../../types';
import {
  extractAuthContext,
  isAuthContext,
  isProjectId,
  mcpError,
  resolveProjectId,
} from './mcp-tool.utils';

export const GET_SECTION_ASSET_TOOL_NAME = 'get_section_asset';

export const getSectionAssetParameters = z.object({
  workItemId: z.string().uuid().describe('The work item that owns the asset.'),
  sectionKey: z
    .string()
    .min(1)
    .describe(
      'The section key shown in the read, e.g. "concept_art" from [Image section "concept_art": PNG, 840 KB].',
    ),
});

type SectionAssetFailure =
  | 'work_item_not_found'
  | 'section_not_defined'
  | 'section_not_asset'
  | 'section_empty'
  | 'section_content_invalid';

const FAILURE_MESSAGES: Record<SectionAssetFailure, string> = {
  work_item_not_found: 'Work item not found.',
  section_not_defined: 'This work item type has no section with that key.',
  section_not_asset:
    'That section is not an image section, so it has no asset. Read its text with get_full_entity.',
  section_empty: 'That image section is empty.',
  section_content_invalid:
    'The saved image in that section is not a readable PNG, JPEG or WebP image.',
};

/**
 * Returns the saved bytes of one image section as an MCP image block. The
 * server owns access and section resolution; the local CLI proxy turns the
 * block into a private file. Bytes are returned exactly as stored, never
 * resized or re-encoded, and never appear in text or logs.
 */
@Injectable()
export class SectionAssetToolsProvider {
  private readonly logger = new Logger(SectionAssetToolsProvider.name);

  constructor(
    private readonly taskService: TaskService,
    private readonly workItemTypeRegistry: WorkItemTypeRegistryService,
  ) {}

  @Tool({
    name: GET_SECTION_ASSET_TOOL_NAME,
    description:
      'Open the saved image from one image section of a work item. Use it when a read ' +
      '(get_full_entity, get_context, a parent summary) shows a note such as ' +
      '[Image section "concept_art": PNG, 840 KB] and you need to see the artwork: pass the ' +
      'work item id and that section key. Returns { path, mimeType, sizeBytes } for a private ' +
      'local copy of exactly the saved image; open the path with your file or image reader. ' +
      'Each call writes a new file reflecting the current saved image. Files are deleted when ' +
      'the session goes idle or finishes, so after a resume ask again instead of reusing an ' +
      'earlier path.',
    parameters: getSectionAssetParameters,
  })
  async getSectionAsset(
    params: z.infer<typeof getSectionAssetParameters>,
    _context: Context,
    request: Request,
  ): Promise<CallToolResult> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) return auth;
    const projectId = resolveProjectId({}, request);
    if (!isProjectId(projectId)) return projectId;

    const { workItemId, sectionKey } = params;
    const fail = (code: SectionAssetFailure, itemType?: string) => {
      this.logger.warn('get_section_asset.rejected', {
        code,
        workItemId,
        sectionKey,
        itemType,
      });
      return mcpError(FAILURE_MESSAGES[code]);
    };

    const task = await this.taskService.findOneByOrganization(
      auth.organizationId,
      workItemId as TaskId,
    );
    // A missing item and an item outside this project read the same, so the
    // error reveals nothing about items the caller cannot see.
    if (!task || task.projectId !== projectId) {
      return fail('work_item_not_found');
    }

    const definition = this.workItemTypeRegistry
      .getRulesForProject(task.type, projectId)
      ?.sectionDefinitions.find(({ key }) => key === sectionKey);
    if (!definition) {
      return fail('section_not_defined', task.type);
    }
    if (!isImageSectionDefinition(definition)) {
      return fail('section_not_asset', task.type);
    }

    const stored = task.sections?.find(
      ({ key }) => key === sectionKey,
    )?.materializedMarkdown;
    if (!stored?.trim()) {
      return fail('section_empty', task.type);
    }
    const validation = validateImageSectionContent(stored);
    if (!validation.success) {
      return fail('section_content_invalid', task.type);
    }

    const image = JSON.parse(
      validation.canonicalContent,
    ) as ImageSectionContent;
    const sizeBytes = Buffer.byteLength(image.data, 'base64');
    this.logger.debug('get_section_asset.served', {
      workItemId,
      sectionKey,
      itemType: task.type,
      mimeType: image.mimeType,
      sizeBytes,
    });

    return {
      content: [
        { type: 'image', data: image.data, mimeType: image.mimeType },
        {
          type: 'text',
          text: JSON.stringify({ mimeType: image.mimeType, sizeBytes }),
        },
      ],
    };
  }
}
