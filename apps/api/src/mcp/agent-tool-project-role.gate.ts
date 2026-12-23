import {
  ForbiddenException,
  Injectable,
  Logger,
  type OnModuleInit,
} from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MCP_TOOL_METADATA_KEY, type ToolMetadata } from '@rekog/mcp-nest';
import type { Request } from 'express';
import { type ProjectRef, toRef } from '../auth/project-operation';
import { ProjectAccessService } from '../auth/services/project-access.service';
import { ProjectResourceAccessService } from '../auth/services/project-resource-access.service';
import {
  type AuthContext,
  extractAuthContext,
  isAuthContext,
  isProjectId,
  mcpError,
  resolveProjectId,
} from './tools/mcp-tool.utils';

type ToolParams = Record<string, unknown>;
type ToolHandler = (
  params: ToolParams,
  context: unknown,
  request: Request,
) => Promise<unknown>;

/** Tools that only return data. Any tool missing here is a project change. */
export const AGENT_READ_TOOLS: ReadonlySet<string> = new Set([
  'find_diagram_elements',
  'get_agent_session',
  'get_agent_sessions',
  'get_authoring_guidance',
  'get_changes',
  'get_context',
  'get_diagram',
  'get_edges',
  'get_entity_identities',
  'get_external_record_current_source',
  'get_feature_sync_context',
  'get_full_entity',
  'get_future_revision',
  'get_help_node',
  'get_hints_by_session',
  'get_hints_for_items',
  'get_proposal',
  'get_proposal_group_authoring_snapshot',
  'get_recently_viewed',
  'get_report_body',
  'get_report_schema',
  'get_section_asset',
  'get_tool_guidance',
  'get_work_item_type',
  'get_work_item_type_guidance_batch',
  'list_features',
  'list_goals',
  'list_linked_work_items',
  'list_reports_by_entity',
  'list_services',
  'resolve_work_item_type_statuses',
  'search_help',
  'search_implementation_hints',
  'unified_search',
]);

/** Tools that change an item found by ID, so its stored project decides. */
const CHANGED_ITEMS: Readonly<
  Record<string, (params: ToolParams, request: Request) => ProjectRef[]>
> = {
  create_implementation_hint: (_params, request) => serviceInHeader(request),
  edit_implementation_hint: (params, request) => [
    ...toRef('implementationHint', 'hintId', params.hintId),
    ...serviceInHeader(request),
  ],
  delete_implementation_hint: (params) =>
    toRef('implementationHint', 'hintId', params.hintId),
};

function isObject(value: unknown): value is Record<string, ToolHandler> {
  return typeof value === 'object' && value !== null;
}

function serviceInHeader(request: Request): ProjectRef[] {
  return toRef('service', 'X-Service-ID', request.headers['x-service-id']);
}

/**
 * Refuses agent tools that change a project when the person behind the agent
 * may only read it.
 *
 * Every registered tool is wrapped at startup, so a new tool is refused for
 * read-only roles until it is listed as a read. The check runs on the request
 * the tool itself acts on: an MCP session keeps the request that opened it, and
 * the library's own tool guards never see a call's arguments.
 */
@Injectable()
export class AgentToolProjectRoleGate implements OnModuleInit {
  private readonly logger = new Logger(AgentToolProjectRoleGate.name);

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly metadataScanner: MetadataScanner,
    private readonly access: ProjectAccessService,
    private readonly resources: ProjectResourceAccessService,
  ) {}

  onModuleInit(): void {
    for (const provider of this.discovery.getProviders()) {
      const instance: unknown = provider.instance;
      if (!provider.metatype || !isObject(instance)) {
        continue;
      }

      const methodNames = this.metadataScanner.getAllMethodNames(instance);
      for (const methodName of methodNames) {
        const handler = instance[methodName];
        const tool: ToolMetadata | undefined =
          handler && Reflect.getMetadata(MCP_TOOL_METADATA_KEY, handler);
        if (!handler || !tool || AGENT_READ_TOOLS.has(tool.name)) {
          continue;
        }
        if (!provider.isDependencyTreeStatic()) {
          throw new Error(
            `Agent tool ${tool.name} must belong to a singleton provider, or ` +
              'its project role check would be skipped.',
          );
        }
        this.wrap(instance, methodName, handler, tool.name);
      }
    }
  }

  private wrap(
    instance: object,
    methodName: string,
    handler: ToolHandler,
    toolName: string,
  ): void {
    const runTool: ToolHandler = handler.bind(instance);
    const checked: ToolHandler = async (params, context, request) => {
      const refusal = await this.refusal(toolName, params, request);
      return refusal ?? runTool(params, context, request);
    };
    // The MCP library finds tools by the metadata on the method.
    for (const key of Reflect.getOwnMetadataKeys(handler)) {
      Reflect.defineMetadata(key, Reflect.getMetadata(key, handler), checked);
    }
    Object.defineProperty(instance, methodName, {
      value: checked,
      configurable: true,
      writable: true,
    });
  }

  private async refusal(
    toolName: string,
    params: ToolParams,
    request: Request,
  ): Promise<CallToolResult | null> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) {
      return auth;
    }

    const changedItems = CHANGED_ITEMS[toolName];
    const projectIds = changedItems
      ? await this.storedOwners(toolName, changedItems(params, request), auth)
      : this.projectOfCall(params, request);
    if (!Array.isArray(projectIds)) {
      return projectIds;
    }

    try {
      for (const projectId of projectIds) {
        await this.access.assertProjectRole(
          projectId,
          auth.user.userId,
          'changeProjectContent',
          `MCP ${toolName}`,
        );
      }
      return null;
    } catch (error) {
      if (!(error instanceof ForbiddenException)) {
        throw error;
      }
      return mcpError(
        `${toolName} was refused and changed nothing: this user's role in ` +
          'the project only lets them read it. A project owner can change ' +
          'their role.',
      );
    }
  }

  private projectOfCall(
    params: ToolParams,
    request: Request,
  ): string[] | CallToolResult {
    const named = params.projectId;
    const projectId = resolveProjectId(
      typeof named === 'string' ? { projectId: named } : {},
      request,
    );
    return isProjectId(projectId) ? [projectId] : projectId;
  }

  private async storedOwners(
    toolName: string,
    items: ProjectRef[],
    auth: AuthContext,
  ): Promise<string[] | CallToolResult> {
    const projectIds: string[] = [];
    for (const { resource, id } of items) {
      const owner = await this.resources.findOwningProject(
        auth.organizationId,
        resource,
        id,
        auth.user.userId,
      );
      if (!owner) {
        this.logger.warn('Agent tool refused: item not found', {
          userId: auth.user.userId,
          organizationId: auth.organizationId,
          operation: `MCP ${toolName}`,
          resource,
          id,
        });
        return mcpError(`${toolName}: ${resource} ${id} was not found.`);
      }
      if (owner.projectId) {
        projectIds.push(owner.projectId);
      }
    }
    return projectIds;
  }
}
