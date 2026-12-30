import { sessionPromptDeclarationsOf } from '../agents/prompts/platform-prompt-context';
import { getCacheInclusiveInputTokens } from '../provider-usage/cache-inclusive-input';
import type { ReportUsageExecution } from '../provider-usage/report-usage-executions';
import { readRestrictionFor } from '../shared/api/read-restriction';
import type { TokenUsage } from '../session/types';
import { randomUUID } from 'node:crypto';
import { TurnPlatformMcpProxy } from '../agents/platform-mcp-proxy/turn-proxy';
import { childPlatformMcpProxies } from '../agents/platform-mcp-proxy/child-proxy-registry';
import { ActivePlatformToolCatalog } from '../agents/platform-mcp-proxy/catalog';
import { buildPlatformMcpProxyMcpConfig } from '../agents/platform-mcp-proxy/mcp-config';
import {
  filterInertBuiltinTools,
  filterInertPlatformTools,
  isInertSubmissionToolAllowed,
} from './inert-execution-policy';
import type { CreateReportProxy } from '../agents/submission-tools/create-report-proxy';
import { CODEX_MCP_ONLY_FEATURE_OVERRIDES } from '../agents/providers/codex/mcp-only-features';
import {
  composeFreshPlatformPromptDelivery,
  resolveProviderPlatformPromptDeliveryMode,
  PLATFORM_PROMPT_DELIVERY_MODE,
  type PlatformPromptFreshDelivery,
} from '../agents/providers/platform-prompt-delivery';
import { applyCodexSessionReviewerPolicy } from '../agents/providers/codex/codex-session-policy';
/** Executes a launcher-resolved prompt in one isolated provider session. */

import path from 'node:path';
import { CLAUDE_WRITE_PATH_FIELDS } from '../agents/sandbox/file-tool-check';
import { usesSharedSandbox } from '../agents/sandbox/rollout';
import { RunWorkspaceWriteBoundary } from '../agents/workspace-write-boundary';
import {
  ClaudeCodeSdkClient,
  CodexSdkClient,
  type CodexSdkConfigValue,
  type ClaudeCodePermissionResult,
  type ClaudeCodeSdkEvent,
  type CodexSdkConfigOverrides,
  type CodexSdkEvent,
  type CodexSdkServerRequest,
  type CodexSdkTokenUsage,
} from '../agent-runtime/index';
import type { AgentOutputHandler } from '../agents/agent-event-stream';
import type { OAuthClient } from '../auth/index';
import type {
  AgentStartupPromptInputResult,
  PromptTypeHandler,
  SubagentConfig,
} from '../agents/prompt-type-handler';
import { buildMcpServerConfig, resolveHintPromptAccess } from '../agents/mcp-server-config';
import { buildPlatformSystemPrompt } from '../agents/prompts/common';
import type { SessionStartContext } from '../agents/prompts/session-start-context';
import {
  loadProviderEventNormalizationConfig,
  normalizeClaudeResultUsage,
} from '../agents/providers/provider-event-normalization';
import { resolveAgentProviderId } from '../agents/providers/provider-config';
import { mapCodexEvent } from '../agents/providers/codex/codex-event-mapper';
import {
  resolveCodexPermissionPlan,
  type CodexPermissionPlan,
} from '../agents/providers/codex/codex-permissions';
import { emitNormalizedSubagentEvent } from '../agents/subagent-event-pipe';
import {
  buildSubmissionToolsMcpConfig,
  longestSubmissionToolDurationMs,
} from '../agents/submission-tools/mcp-config';
import { summarizeClaudeInitToolExposure } from '../agents/providers/claude/init-tool-exposure';
import type { PassThroughSubmissionToolDeclaration } from '../agents/submission-tools/types';
import type { SubmissionToolRegistry } from '../agents/submission-tools/registry';
import type { LocalAgentEndpoint } from '../server/local-base-url';
import type { ServerLogger } from '../server/logger';
import { requestContext } from '../server/request-context';
import type { AgenticSession } from '../session/types';
import type { LocalReasoningEffort } from '../shared/agent-bridge-contract/index';
import type { LocalContextData } from '../shared/agent-bridge-contract/runtime-types';
import type { ProviderPhase, ReportChainEntry } from './types';

const MCP_SERVER_NAME = 'heyhey-platform';
const AGENT_ID = 'claude-subagent';
const CODEX_AGENT_ID = 'codex-subagent';
const CODEX_MCP_ELICITATION_METHOD = 'mcpServer/elicitation/request';
const HEYHEY_MCP_SERVER_NAMES = new Set(['heyhey-platform', 'heyhey-submission-tools']);

const extractAssistantText = (event: ClaudeCodeSdkEvent): string | null => {
  const message = event['message'] as Record<string, unknown> | undefined;
  if (!message) return null;
  const content = message['content'] as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const item of content) {
    if (item['type'] === 'text' && typeof item['text'] === 'string') {
      parts.push(item['text']);
    }
  }
  return parts.length > 0 ? parts.join('') : null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const readTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readMcpElicitationBody = (request: CodexSdkServerRequest): Record<string, unknown> => {
  const params = request.params ?? {};
  return isRecord(params['request']) ? params['request'] : params;
};

const readMcpElicitationMeta = (request: CodexSdkServerRequest): Record<string, unknown> | null => {
  const params = request.params ?? {};
  const body = readMcpElicitationBody(request);
  if (isRecord(body['_meta'])) return body['_meta'];
  if (isRecord(body['meta'])) return body['meta'];
  if (body !== params && isRecord(params['_meta'])) return params['_meta'];
  if (body !== params && isRecord(params['meta'])) return params['meta'];
  return null;
};

const parseMcpElicitationMessage = (
  message: string | null,
): { serverName: string | null; toolName: string | null } => {
  if (!message) return { serverName: null, toolName: null };
  const match = /^Allow the (.+?) MCP server to run tool ["'](.+?)["']\??$/u.exec(message.trim());
  return {
    serverName: match?.[1] ?? null,
    toolName: match?.[2] ?? null,
  };
};

const readMcpElicitationTool = (
  request: CodexSdkServerRequest,
): { serverName: string | null; toolName: string | null; qualifiedToolName: string | null } => {
  const body = readMcpElicitationBody(request);
  const meta = readMcpElicitationMeta(request);
  const fromMessage = parseMcpElicitationMessage(readTrimmedString(body['message']));
  const serverName = readTrimmedString(body['serverName']) ?? fromMessage.serverName;
  const toolName = readTrimmedString(meta?.['tool_name']) ?? fromMessage.toolName;
  return {
    serverName,
    toolName,
    qualifiedToolName: toolName
      ? serverName
        ? `mcp__${serverName}__${toolName}`
        : toolName
      : null,
  };
};

const shellQuote = (arg: string): string => {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/u.test(arg)) return arg;
  return `'${arg.replace(/'/gu, `'\\''`)}'`;
};

const isShellProgram = (program: string): boolean =>
  program === 'sh' ||
  program === 'bash' ||
  program === 'zsh' ||
  program === '/bin/sh' ||
  program === '/bin/bash' ||
  program === '/bin/zsh';

const tokenizeShellWrapper = (command: string): readonly string[] | null => {
  const trimmed = command.trim();
  if (trimmed.length === 0) return null;

  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (quote) return null;
  if (hasToken) tokens.push(current);
  return tokens.length > 0 ? tokens : null;
};

const unwrapShellWrappedCommand = (command: readonly string[]): string | null => {
  if (command.length !== 3) return null;
  const [program, shellFlag, innerCommand] = command;
  if (
    program &&
    shellFlag &&
    innerCommand &&
    isShellProgram(program) &&
    (shellFlag === '-c' || shellFlag === '-lc')
  ) {
    return innerCommand;
  }
  return null;
};

const codexCommandToBashInput = (params: Record<string, unknown>): { command: string } | null => {
  const command = params['command'];
  if (typeof command === 'string') {
    const shellWrapped = unwrapShellWrappedCommand(tokenizeShellWrapper(command) ?? []);
    return { command: shellWrapped ?? command };
  }
  if (Array.isArray(command) && command.every((item): item is string => typeof item === 'string')) {
    const shellWrapped = unwrapShellWrappedCommand(command);
    return { command: shellWrapped ?? command.map(shellQuote).join(' ') };
  }
  return null;
};

type PlatformMcpServerEntry = {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
};

const toPlatformMcpEntry = (value: unknown): PlatformMcpServerEntry | null => {
  if (!isRecord(value)) return null;
  const url = value['url'];
  if (typeof url !== 'string' || url.trim().length === 0) return null;
  const headers = isRecord(value['headers'])
    ? Object.fromEntries(
        Object.entries(value['headers']).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    : undefined;
  return {
    url,
    ...(typeof value['type'] === 'string' ? { type: value['type'] } : {}),
    ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
  };
};

const toCodexPlatformMcpConfig = (entry: PlatformMcpServerEntry): CodexSdkConfigOverrides => ({
  mcp_servers: {
    'heyhey-platform': {
      url: entry.url ?? '',
      ...(entry.headers ? { http_headers: entry.headers } : {}),
    },
  },
});

const toCodexSubmissionMcpConfig = (
  serverName: string,
  serverEntry: unknown,
): CodexSdkConfigOverrides | null => {
  const entry = toPlatformMcpEntry(serverEntry);
  if (!entry?.url) return null;
  return {
    mcp_servers: {
      [serverName]: {
        url: entry.url,
      },
    },
  };
};

const mergeCodexMcpConfigs = (
  configs: ReadonlyArray<CodexSdkConfigOverrides | null>,
): CodexSdkConfigOverrides | undefined => {
  const mcpServers: Record<string, CodexSdkConfigValue> = {};
  for (const config of configs) {
    const value = config?.['mcp_servers'];
    if (!isRecord(value)) continue;
    Object.assign(mcpServers, value as Record<string, CodexSdkConfigValue>);
  }
  return Object.keys(mcpServers).length > 0 ? { mcp_servers: mcpServers } : undefined;
};

const applyCodexWorkspaceContainment = (
  config: CodexSdkConfigOverrides | undefined,
  workspaceWriteConfig: NonNullable<CodexPermissionPlan['workspaceWriteConfig']>,
): CodexSdkConfigOverrides => ({
  ...(config ?? {}),
  ...workspaceWriteConfig,
});

export type ChildContextReader = (sessionId: string) => Promise<LocalContextData | null>;
export interface SubAgentArgs {
  onContextReader?: (reader: ChildContextReader | null) => void;
  usageExecution?: ReportUsageExecution;
  childSubmissionTool?: PassThroughSubmissionToolDeclaration;
  onProviderSessionId?: (id: string) => Promise<void>;
  reportProxy?: CreateReportProxy;
  session: AgenticSession;
  handler: PromptTypeHandler<unknown>;
  config: SubagentConfig;
  prompt: string;
  sessionStartContext: SessionStartContext;
  touchedFiles: readonly string[];
  onAgentOutput: AgentOutputHandler;
  oauthClient: OAuthClient;
  logger: ServerLogger;
  signal?: AbortSignal;
  cwd: string;
  allowedRepositoryRoots?: readonly string[];
  priorReports: ReadonlyArray<Readonly<ReportChainEntry>>;
  startupPromptInput?: AgentStartupPromptInputResult;
  model?: string;
  reasoningEffort?: LocalReasoningEffort;
  /** A Fast mode the user chose for this child; absent runs the child without Fast mode. */
  fastMode?: boolean;
  submissionToolRegistry: SubmissionToolRegistry;
  localAgentEndpoint: LocalAgentEndpoint;
  /**
   * Provider-reported tokens (input, cache and output) this child may spend.
   * The host aborts the child once usage passes it; a prompt-stated budget
   * alone is not honoured by models.
   */
  tokenBudget?: number;
}

/** Context usage read from a subagent's live session just before it disconnects. */
export interface SubAgentContextReading {
  providerSessionId: string;
  usage: LocalContextData;
}

export interface SubAgentResult {
  providerSessionId?: string;
  assistantCompleted: boolean;
  outputText?: string;
  /** Present only for a handler whose session counts for context; null when unreadable. */
  contextReading?: SubAgentContextReading | null;
  /** True when the host stopped the child for passing its token budget; outputText is partial. */
  budgetExhausted?: boolean;
  /** Provider-reported usage. A field is absent when the provider reported nothing for it. */
  usage: SubAgentUsage;
}

export interface SubAgentUsage {
  /** Established inclusive input, independent of missing cache-detail fields. */
  cacheInclusiveInputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheAvailability?: NonNullable<AgenticSession['tokenUsage']>['cacheAvailability'];
  inputTokens?: number;
  outputTokens?: number;
  toolCalls?: number;
}

/** Provider-reported cumulative usage replaces earlier snapshots. */
class ChildUsageMeter {
  private providerUsage: TokenUsage | null = null;
  private readonly toolUseIds = new Set<string>();
  private observedTools = false;

  public recordClaudeAssistant(event: ClaudeCodeSdkEvent): void {
    const message = event['message'];
    if (!isRecord(message) || !Array.isArray(message['content'])) return;
    this.observedTools = true;
    for (const block of message['content']) {
      if (isRecord(block) && block['type'] === 'tool_use' && typeof block['id'] === 'string') {
        this.toolUseIds.add(block['id']);
      }
    }
  }

  public recordToolIds(ids: readonly string[]): void {
    this.observedTools = true;
    for (const id of ids) {
      this.toolUseIds.add(id);
    }
  }

  public recordUsage(usage: TokenUsage): void {
    this.providerUsage = usage;
  }

  public read(provider: string): SubAgentUsage {
    const usage = this.providerUsage;
    const cacheInclusiveInputTokens = usage
      ? getCacheInclusiveInputTokens(provider, usage)
      : undefined;
    return {
      ...(cacheInclusiveInputTokens !== undefined ? { cacheInclusiveInputTokens } : {}),
      ...(usage
        ? {
            ...(usage.inputTokens !== null ? { inputTokens: usage.inputTokens } : {}),
            ...(usage.outputTokens !== null ? { outputTokens: usage.outputTokens } : {}),
            ...(usage.cacheReadInputTokens !== null
              ? { cacheReadInputTokens: usage.cacheReadInputTokens }
              : {}),
            ...(usage.cacheCreationInputTokens !== null
              ? { cacheCreationInputTokens: usage.cacheCreationInputTokens }
              : {}),
            cacheAvailability: usage.cacheAvailability,
          }
        : {}),
      ...(this.observedTools ? { toolCalls: this.toolUseIds.size } : {}),
    };
  }
}

/**
 * Host-side token budget for one child. Usage is the provider's own count of
 * input, cache and output tokens; passing the budget aborts the child through
 * a signal linked to the caller's.
 */
class TokenBudgetGuard {
  private readonly controller = new AbortController();
  private exhausted = false;

  public constructor(
    private readonly budget: number,
    parent: AbortSignal | undefined,
    private readonly onExhausted: (tokensUsed: number) => void,
  ) {
    if (parent?.aborted) this.controller.abort(parent.reason);
    parent?.addEventListener('abort', () => this.controller.abort(parent.reason), { once: true });
  }

  public get signal(): AbortSignal {
    return this.controller.signal;
  }

  public get isExhausted(): boolean {
    return this.exhausted;
  }

  public record(tokensUsed: number): void {
    if (this.exhausted || tokensUsed <= this.budget) return;
    this.exhausted = true;
    this.onExhausted(tokensUsed);
    this.controller.abort(new Error('Subagent token budget exhausted'));
  }
}

const readTokenCount = (usage: Record<string, unknown>, key: string): number => {
  const value = usage[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

/** One Claude assistant message's total tokens; streamed copies of a message repeat its usage. */
const readClaudeMessageUsage = (
  event: ClaudeCodeSdkEvent,
): { messageId: string; tokens: number } | null => {
  const message = event['message'];
  if (!isRecord(message) || typeof message['id'] !== 'string' || !isRecord(message['usage'])) {
    return null;
  }
  const usage = message['usage'];
  return {
    messageId: message['id'],
    tokens:
      readTokenCount(usage, 'input_tokens') +
      readTokenCount(usage, 'cache_creation_input_tokens') +
      readTokenCount(usage, 'cache_read_input_tokens') +
      readTokenCount(usage, 'output_tokens'),
  };
};

/**
 * Read the live session's context usage before disconnect, because a finished
 * subagent's client can no longer report it. Best-effort: a failed read is
 * logged and yields null so it never fails the subagent.
 */
const readChildContext = async (input: {
  client: { getSessionId(): string | null | undefined; getContextUsage(): unknown };
  logger: ServerLogger;
  runId: string;
  adapterId: string;
}): Promise<SubAgentContextReading | null> => {
  const providerSessionId = input.client.getSessionId();
  if (!providerSessionId) return null;
  try {
    // Same already-validated boundary cast the provider runners use.
    const usage = (await input.client.getContextUsage()) as LocalContextData;
    return { providerSessionId, usage };
  } catch (error) {
    requestContext.log(input.logger, 'warn', 'local.subagent.context_usage.read_failed', {
      runId: input.runId,
      adapterId: input.adapterId,
      providerSessionId,
      error,
    });
    return null;
  }
};

const CLAUDE_FILE_CHANGING_TOOLS = ['Bash', ...Object.keys(CLAUDE_WRITE_PATH_FIELDS)];

/** The write limits of one child session, which live only as long as it does. */
const createChildBoundary = (input: {
  provider: 'claude' | 'codex';
  session: AgenticSession;
  cwd: string;
  roots: ReadonlySet<string>;
  logger: ServerLogger;
}): Promise<RunWorkspaceWriteBoundary> =>
  RunWorkspaceWriteBoundary.create(
    {
      ok: true,
      runMode: 'default',
      repositoryPathForRunStarted: input.cwd,
      cwd: input.cwd,
      allowedRepositoryRoots: [...input.roots],
      bindingRepositoryPath: input.cwd,
      workspaceRoot: null,
    },
    // The previous sandbox keeps a child's launch files in its own temporary folder.
    usesSharedSandbox(input.provider)
      ? { evaluationWorkspace: input.session.workspaceBound === true, logger: input.logger }
      : undefined,
  );

export class SubAgent {
  private providerSessionId?: string;
  private releaseProxy: (() => void) | null = null;
  private readonly usageMeter = new ChildUsageMeter();
  private releaseSubmissionContext: (() => void) | null = null;

  constructor(private readonly args: SubAgentArgs) {}

  private exposeContext(client: Parameters<typeof readChildContext>[0]['client']): void {
    this.args.onContextReader?.(async (sessionId) => {
      if (client.getSessionId() !== sessionId) {
        return null;
      }
      const { logger, session, config } = this.args;
      const reading = await readChildContext({
        client,
        logger,
        runId: session.agentic_session_id,
        adapterId: config.adapterId,
      });
      return reading?.usage ?? null;
    });
  }

  /** Keeps the last real provider identity; pending placeholders are never retained. */
  private retainProviderSessionId(id: string | null | undefined): void {
    if (id && !id.startsWith('pending_')) {
      this.providerSessionId = id;
    }
  }

  async execute(): Promise<SubAgentResult> {
    try {
      return await this.executeSession();
    } finally {
      try {
        if (this.providerSessionId) {
          await this.args.onProviderSessionId?.(this.providerSessionId);
        }
      } finally {
        this.releaseProxy?.();
        this.releaseSubmissionContext?.();
      }
    }
  }

  private async executeSession(): Promise<SubAgentResult> {
    const {
      session,
      handler,
      config: requestedConfig,
      prompt,
      sessionStartContext,
      touchedFiles,
      onAgentOutput,
      oauthClient,
      logger,
      signal: parentSignal,
      cwd,
      allowedRepositoryRoots,
      priorReports,
      startupPromptInput,
      model,
      reasoningEffort,
      fastMode,
      submissionToolRegistry,
      localAgentEndpoint,
      tokenBudget,
    } = this.args;
    const config = session.inert
      ? {
          ...requestedConfig,
          builtinAllowedTools: filterInertBuiltinTools(requestedConfig.builtinAllowedTools),
          codexSandboxMode: 'read-only' as const,
        }
      : requestedConfig;
    const signal = parentSignal;
    const runId = session.agentic_session_id;

    logger.debug('local.subagent.provider_session.action', {
      runId,
      providerSessionAction: 'mint',
      promptType: handler.promptType,
      launchServiceId: session.launchServiceId ?? null,
      services: session.services ?? [],
      cwd,
      processCwd: process.cwd(),
      priorPlanReportIds: priorReports
        .filter((report) => report.reportType === 'PLAN')
        .map((report) => report.reportId),
      startupInputAvailable: startupPromptInput !== undefined,
      startupInputDelivered: startupPromptInput !== undefined,
    });
    if (startupPromptInput) {
      const { provenance } = startupPromptInput;
      requestContext.log(logger, 'info', 'local.subagent.startup_context', {
        runId,
        providerSessionAction: 'create',
        templateKey: provenance.templateKey,
        ownershipSource: provenance.ownershipSource,
        revisionId: provenance.revisionId,
        revisionNumber: provenance.revisionNumber,
      });
    }
    const mcpContext = {
      inert: session.inert === true,
      searchScope: session.searchScope,
      readRestriction: readRestrictionFor({ inert: session.inert }) ?? handler.readRestriction,
      ...(session.contextMetadata?.projectId
        ? { projectId: session.contextMetadata.projectId }
        : {}),
      ...(session.conversationId ? { conversationId: session.conversationId } : {}),
      ...(session.launchServiceId ? { serviceId: session.launchServiceId } : {}),
      agentSessionId: session.agentic_session_id,
    };
    const toolFree =
      config.mcpAllowedTools.length === 0 &&
      config.builtinAllowedTools.length === 0 &&
      config.submissionTools === 'none';
    const useScopedMcpProxy = session.inert || config.mcpOnly;
    const mcpConfig =
      toolFree || useScopedMcpProxy
        ? { mcpServers: {} }
        : await buildMcpServerConfig(oauthClient, mcpContext);

    const providerId = resolveAgentProviderId(session.provider);
    if (providerId !== 'claude' && providerId !== 'codex') {
      throw new Error(
        `Subagent provider "${providerId}" is not supported for promptType "${handler.promptType}".`,
      );
    }

    // A child's answer is not the reply a visual would be placed in.
    const { inlineVisualGuidance: _replyOnly, ...childPromptDeclarations } =
      sessionPromptDeclarationsOf(handler);

    const platformSystemPrompt = buildPlatformSystemPrompt(
      sessionStartContext.workItemTypeDefinitions,
      {
        provider: providerId,
        model: model ?? session.model ?? null,
        ...childPromptDeclarations,
      },
      {
        provider: providerId,
        intentFirst: sessionStartContext.intentFirst,
        maturity: sessionStartContext.maturity,
        hints: resolveHintPromptAccess(sessionStartContext.hintsEnabled, config.mcpAllowedTools),
        productDevelopment: sessionStartContext.productDevelopment,
      },
    );

    const mcpAllowedShortNames = session.inert
      ? [...filterInertPlatformTools(config.mcpAllowedTools)]
      : [...config.mcpAllowedTools];
    const allowedMcpTools = mcpAllowedShortNames.map((tool) => `mcp__${MCP_SERVER_NAME}__${tool}`);
    const allowedMcpToolsSet = new Set(allowedMcpTools);
    const allowedBuiltinSet = new Set(config.builtinAllowedTools);
    const readOnlyFilesystem = session.inert === true || handler.readOnlyFilesystem === true;
    const touchedFilesSet = new Set(touchedFiles);

    // Use the Run-resolved roots verbatim when present. In worktree-backed
    // sessions, service metadata may still name ordinary checkouts and must
    // never widen the provider's write authority.
    const allowedRepoRoots = new Set<string>(
      (allowedRepositoryRoots ?? [cwd]).map((root) => path.resolve(root)),
    );

    // If this run has submission tools registered (e.g. a pass-through
    // report tool on the project_assistant subagent), expose them via the
    // CLI's local HTTP MCP server. Mirrors the same attachment in
    // `session-runner-claude.ts` for provider-session runners.
    const runRegistration = submissionToolRegistry.getByRunId(runId);
    const cliBaseUrl = localAgentEndpoint.get();
    let submissionAllowedTools: readonly string[] = [];
    let mcpToolTimeoutMs: number | null = null;
    let mcpServers: Record<string, unknown> = mcpConfig.mcpServers;
    if (useScopedMcpProxy && mcpAllowedShortNames.length > 0) {
      if (!cliBaseUrl) {
        throw new Error('Scoped child MCP tools require the local MCP endpoint.');
      }
      const proxy = new TurnPlatformMcpProxy({
        runId,
        turnId: randomUUID(),
        context: mcpContext,
        catalog: new ActivePlatformToolCatalog({ exactTools: mcpAllowedShortNames }),
        activeHandlerPromptType: handler.promptType,
        logger,
      });
      const unregister = childPlatformMcpProxies.register(proxy);
      this.releaseProxy = () => {
        proxy.close();
        unregister();
      };
      mcpServers = buildPlatformMcpProxyMcpConfig({ mount: proxy.mount, cliBaseUrl }).mcpServers;
    }
    if (
      config.submissionTools !== 'none' &&
      runRegistration &&
      cliBaseUrl &&
      (runRegistration.tools.length > 0 || this.args.childSubmissionTool)
    ) {
      const availableTools = this.args.childSubmissionTool
        ? [...runRegistration.tools, this.args.childSubmissionTool]
        : runRegistration.tools;
      const childTools = config.submissionToolNames
        ? availableTools.filter((tool) => config.submissionToolNames?.includes(tool.name))
        : availableTools;
      // The child may call the parent's tools that are active now, plus its own tool.
      const parentActiveToolNames =
        runRegistration.activeToolNames ?? runRegistration.tools.map((tool) => tool.name);
      const childActiveToolNames = childTools
        .map((tool) => tool.name)
        .filter(
          (name) =>
            name === this.args.childSubmissionTool?.name || parentActiveToolNames.includes(name),
        );
      const childRegistration =
        this.args.usageExecution || this.args.childSubmissionTool
          ? submissionToolRegistry.registerChild(
              {
                ...runRegistration,
                tools: childTools,
                activeToolNames: childActiveToolNames,
              },
              this.args.usageExecution?.executionId,
            )
          : runRegistration;
      if (childRegistration !== runRegistration) {
        this.releaseSubmissionContext = () =>
          submissionToolRegistry.releaseChild(childRegistration.token);
      }
      const submissionConfig = buildSubmissionToolsMcpConfig({
        token: childRegistration.token,
        cliBaseUrl,
        tools: session.inert
          ? childTools.filter((tool) => isInertSubmissionToolAllowed(tool.name))
          : childTools,
      });
      mcpServers = { ...mcpServers, [submissionConfig.serverName]: submissionConfig.serverEntry };
      submissionAllowedTools = submissionConfig.allowedTools;
      mcpToolTimeoutMs = longestSubmissionToolDurationMs(childTools);
      requestContext.log(logger, 'info', 'local.subagent.submission_tools.attached', {
        runId,
        adapterId: config.adapterId,
        toolCount: childTools.length,
        allowedTools: submissionConfig.allowedTools,
        mcpToolTimeoutMs,
      });
    } else {
      requestContext.log(logger, 'info', 'local.subagent.submission_tools.not_attached', {
        runId,
        adapterId: config.adapterId,
        promptType: handler.promptType,
        optedOut: config.submissionTools === 'none',
        hasRunRegistration: runRegistration !== undefined && runRegistration !== null,
        registeredToolCount: runRegistration?.tools.length ?? 0,
        hasCliBaseUrl: Boolean(cliBaseUrl),
      });
    }
    const submissionAllowedSet = new Set(submissionAllowedTools);

    const allowedTools = [
      ...allowedMcpTools,
      ...config.builtinAllowedTools,
      ...submissionAllowedTools,
    ];
    const emitNormalizedEvents = config.emitNormalizedEvents ?? true;
    // Only a Turn-owning subagent feeds the Run's context gauge; a child launched
    // from a provider-session handler's childConfig never reaches Run ingress.
    const countsForContext =
      handler.runnerKind === 'subagent' && handler.providerSessionCountsForContext;
    const delivery = composeFreshPlatformPromptDelivery({
      mode: resolveProviderPlatformPromptDeliveryMode(
        providerId,
        handler.replaceProviderSystemPrompt,
      ),
      assembledPlatformPrompt: platformSystemPrompt,
      resolvedFirstTurnInput: prompt,
    });
    const startSessionConfig = {
      prompt: delivery.firstTurnInput,
      // Children have independent model selections. Fast mode is on only when the user chose it
      // for this child; otherwise saved Claude preferences are disabled so they cannot switch
      // the child's model.
      fastMode: fastMode === true,
      cwd,
      permissionMode: 'default' as const,
      ...(delivery.mode === PLATFORM_PROMPT_DELIVERY_MODE.FULL_SYSTEM_PROMPT
        ? { systemPrompt: delivery.systemPrompt }
        : delivery.mode === PLATFORM_PROMPT_DELIVERY_MODE.APPENDED_SYSTEM_SLOT
          ? { appendSystemPrompt: delivery.appendedSystemPrompt }
          : {}),
      mcpServers,
      ...(mcpToolTimeoutMs === null ? {} : { mcpToolTimeoutMs }),
      allowedTools,
      ...(session.inert || config.mcpOnly
        ? { builtinTools: [...config.builtinAllowedTools], strictMcpConfig: true }
        : {}),
      ...(toolFree ? { builtinTools: [], strictMcpConfig: true } : {}),
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };

    const budgetGuard =
      tokenBudget === undefined
        ? null
        : new TokenBudgetGuard(tokenBudget, signal, (tokensUsed) => {
            requestContext.log(logger, 'info', 'local.subagent.token_budget.exhausted', {
              runId,
              adapterId: config.adapterId,
              tokenBudget,
              tokensUsed,
            });
          });
    const sessionSignal = budgetGuard?.signal ?? signal;

    if (providerId === 'codex') {
      return this.executeCodex({
        session,
        config,
        prompt,
        cwd,
        delivery,
        mcpServers,
        allowedMcpTools,
        allowedBuiltinSet,
        submissionAllowedTools,
        submissionAllowedSet,
        touchedFiles,
        touchedFilesSet,
        allowedRepoRoots,
        enforceWorkspaceContainment: allowedRepositoryRoots !== undefined,
        readOnlyFilesystem,
        onAgentOutput,
        logger,
        signal: sessionSignal,
        budgetGuard,
        runId,
        model,
        reasoningEffort,
        fastMode,
        emitNormalizedEvents,
        countsForContext,
      });
    }

    const client = new ClaudeCodeSdkClient();
    this.exposeContext(client);

    client.onPermissionRequest(
      async (toolName: string, input: unknown): Promise<ClaudeCodePermissionResult> => {
        // Allowlist short-circuit: anything statically permitted is allowed
        // unless the handler also wants to inspect it dynamically. The
        // decidePermission hook runs only for tools NOT in the static
        // allowlist (or for tools the handler explicitly wants to gate, like
        // commit's Bash policy — see commitHandler.decidePermission).
        const inAllowlist =
          allowedMcpToolsSet.has(toolName) ||
          allowedBuiltinSet.has(toolName) ||
          submissionAllowedSet.has(toolName);
        if ((session.inert || toolFree) && !inAllowlist) {
          return { behavior: 'deny', message: 'Tool unavailable to inert execution.' };
        }
        if (config.decidePermission) {
          const result = await config.decidePermission({
            toolName,
            input,
            touchedFiles,
            touchedFilesSet,
            allowedRepoRoots,
            logger,
            runId,
          });
          if (result.behavior === 'allow') {
            return { behavior: 'allow', updatedInput: {} };
          }
          requestContext.log(logger, 'warn', 'local.subagent.permission.denied', {
            runId,
            adapterId: config.adapterId,
            toolName,
            reason: result.message,
          });
          return { behavior: 'deny', message: result.message };
        }
        if (inAllowlist) {
          return { behavior: 'allow', updatedInput: {} };
        }
        requestContext.log(logger, 'warn', 'local.subagent.permission.denied', {
          runId,
          adapterId: config.adapterId,
          toolName,
        });
        return {
          behavior: 'deny',
          message: `Tool is not in the ${config.adapterId} allowlist.`,
        };
      },
    );

    let bufferedAssistantText: string | null = null;
    let lastAssistantText = '';
    let assistantCompleted = false;
    let contextReading: SubAgentContextReading | null | undefined;
    let providerSessionId: string | undefined;
    let firstProviderEventReceived = false;
    let lastProcessingKind: ProviderPhase | null = null;

    const emit = (input: {
      source: 'provider' | 'local';
      eventType: string;
      timestamp: string;
      sessionId: string | null;
      agentId: string | null;
      payload: Record<string, unknown>;
    }): void => {
      onAgentOutput({ event: input });
    };

    const normalizationConfig = emitNormalizedEvents
      ? loadProviderEventNormalizationConfig()
      : null;
    const tokensByMessage = new Map<string, number>();

    client.onEvent((event: ClaudeCodeSdkEvent) => {
      // A provider abort can clear the client's identity before rejecting.
      this.retainProviderSessionId(client.getSessionId());
      const eventType = typeof event['type'] === 'string' ? event['type'] : 'unknown';
      if (eventType === 'assistant') this.usageMeter.recordClaudeAssistant(event);
      if (eventType === 'result')
        this.usageMeter.recordUsage(normalizeClaudeResultUsage(event['usage']));
      if (budgetGuard && eventType === 'assistant') {
        const usage = readClaudeMessageUsage(event);
        if (usage) {
          tokensByMessage.set(
            usage.messageId,
            Math.max(tokensByMessage.get(usage.messageId) ?? 0, usage.tokens),
          );
          let tokensUsed = 0;
          for (const tokens of tokensByMessage.values()) tokensUsed += tokens;
          budgetGuard.record(tokensUsed);
        }
      }
      const eventTimestamp =
        typeof event['timestamp'] === 'string' ? event['timestamp'] : new Date().toISOString();
      const eventSessionId = typeof event['session_id'] === 'string' ? event['session_id'] : null;
      if (this.args.usageExecution) {
        this.args.usageExecution.providerSessionId =
          eventSessionId ?? this.args.usageExecution.providerSessionId;
        this.args.usageExecution.usage = this.usageMeter.read(this.args.session.provider);
      }

      if (normalizationConfig) {
        emitNormalizedSubagentEvent({
          rawEvent: event,
          runId,
          agentId: AGENT_ID,
          onAgentOutput,
          config: normalizationConfig,
        });
      }

      if (!firstProviderEventReceived) {
        firstProviderEventReceived = true;
        lastProcessingKind = 'thinking';
        emit({
          source: 'local',
          eventType: 'processing_status',
          timestamp: new Date().toISOString(),
          sessionId: eventSessionId,
          agentId: AGENT_ID,
          payload: { kind: 'loading.update', loadingText: 'Thinking...', phase: 'thinking' },
        });
      }

      if (eventType === 'assistant' && lastProcessingKind !== 'writing') {
        lastProcessingKind = 'writing';
        emit({
          source: 'local',
          eventType: 'processing_status',
          timestamp: new Date().toISOString(),
          sessionId: eventSessionId,
          agentId: AGENT_ID,
          payload: { kind: 'loading.update', loadingText: 'Writing response...', phase: 'writing' },
        });
      } else if (
        eventType !== 'assistant' &&
        eventType !== 'result' &&
        lastProcessingKind !== 'thinking'
      ) {
        lastProcessingKind = 'thinking';
        emit({
          source: 'local',
          eventType: 'processing_status',
          timestamp: new Date().toISOString(),
          sessionId: eventSessionId,
          agentId: AGENT_ID,
          payload: { kind: 'loading.update', loadingText: 'Thinking...', phase: 'thinking' },
        });
      }

      if (eventType === 'system' && event['subtype'] === 'init') {
        requestContext.log(logger, 'info', 'local.subagent.tool_search.init_diff', {
          runId,
          adapterId: config.adapterId,
          promptType: handler.promptType,
          ...summarizeClaudeInitToolExposure(event, allowedTools, []),
        });
      }

      if (eventType === 'assistant') {
        const text = extractAssistantText(event);
        if (text) {
          if (bufferedAssistantText) {
            emit({
              source: 'provider',
              eventType: 'agent_output',
              timestamp: eventTimestamp,
              sessionId: eventSessionId,
              agentId: AGENT_ID,
              payload: { messageType: 'assistant', summary: bufferedAssistantText },
            });
          }
          bufferedAssistantText = text;
          lastAssistantText = text;
        }
        return;
      }

      if (eventType === 'result') {
        if (bufferedAssistantText) {
          emit({
            source: 'provider',
            eventType: 'agent_output',
            timestamp: eventTimestamp,
            sessionId: eventSessionId,
            agentId: AGENT_ID,
            payload: {
              messageType: 'assistant',
              summary: bufferedAssistantText,
              taskComplete: true,
            },
          });
          bufferedAssistantText = null;
          assistantCompleted = true;
        }
      }
    });

    emit({
      source: 'provider',
      eventType: 'run_started',
      timestamp: new Date().toISOString(),
      sessionId: session.agentic_session_id,
      agentId: AGENT_ID,
      payload: {
        prompt,
        adapterId: config.adapterId,
        providerStartupInput: {
          prompt: startSessionConfig.prompt,
          systemPrompt:
            delivery.mode === PLATFORM_PROMPT_DELIVERY_MODE.FULL_SYSTEM_PROMPT
              ? delivery.systemPrompt
              : delivery.mode === PLATFORM_PROMPT_DELIVERY_MODE.APPENDED_SYSTEM_SLOT
                ? delivery.appendedSystemPrompt
                : null,
        },
      },
    });

    requestContext.log(logger, 'debug', 'local.subagent.started', {
      runId,
      adapterId: config.adapterId,
      projectId: session.contextMetadata?.projectId,
      conversationId: session.conversationId,
      touchedFileCount: touchedFiles.length,
      allowedMcpToolCount: allowedMcpTools.length,
    });

    requestContext.log(logger, 'debug', 'local.subagent.start_session.config', {
      runId,
      adapterId: config.adapterId,
      provider: session.provider,
      modelIncluded: model !== undefined,
      model: model ?? null,
      reasoningEffortIncluded: reasoningEffort !== undefined,
      reasoningEffort: reasoningEffort ?? null,
      allowedToolCount: allowedTools.length,
      mcpServerCount: Object.keys(mcpServers).length,
    });

    // Until Claude has moved to the shared sandbox, only read-only children are limited.
    const canChangeFiles = CLAUDE_FILE_CHANGING_TOOLS.some((tool) => allowedBuiltinSet.has(tool));
    let boundary: RunWorkspaceWriteBoundary | undefined;
    try {
      if (readOnlyFilesystem || (canChangeFiles && usesSharedSandbox('claude'))) {
        boundary = await createChildBoundary({
          provider: 'claude',
          session,
          cwd,
          roots: allowedRepoRoots,
          logger,
        });
        requestContext.log(logger, 'debug', 'local.subagent.write_limits.enforced', {
          readOnlyFilesystem,
          runId,
          adapterId: config.adapterId,
          provider: providerId,
        });
      }
      emit({
        source: 'local',
        eventType: 'processing_status',
        timestamp: new Date().toISOString(),
        sessionId: null,
        agentId: AGENT_ID,
        payload: { kind: 'loading.update', loadingText: 'Starting...', phase: 'starting' },
      });

      await client.startSession(
        {
          ...startSessionConfig,
          ...(readOnlyFilesystem ? { builtinTools: [...config.builtinAllowedTools] } : {}),
          ...(boundary
            ? { workspaceContainment: await boundary.claudeLaunch(readOnlyFilesystem) }
            : {}),
        },
        sessionSignal ? { signal: sessionSignal } : undefined,
      );

      requestContext.log(logger, 'debug', 'local.subagent.completed', {
        runId,
        adapterId: config.adapterId,
        assistantCompleted,
      });
    } catch (error) {
      if (!budgetGuard?.isExhausted) {
        requestContext.log(logger, 'error', 'local.subagent.failed', {
          runId,
          adapterId: config.adapterId,
          error,
        });
        throw error;
      }
    } finally {
      client.onEvent(null);
      if (bufferedAssistantText && !assistantCompleted) {
        emit({
          source: 'provider',
          eventType: 'agent_output',
          timestamp: new Date().toISOString(),
          sessionId: session.agentic_session_id,
          agentId: AGENT_ID,
          payload: { messageType: 'assistant', summary: bufferedAssistantText },
        });
      }

      emit({
        source: 'local',
        eventType: 'run_completed',
        timestamp: new Date().toISOString(),
        sessionId: session.agentic_session_id,
        agentId: null,
        payload: assistantCompleted ? {} : { status: 'error' },
      });

      if (countsForContext) {
        contextReading = await readChildContext({
          client,
          logger,
          runId,
          adapterId: config.adapterId,
        });
      }

      this.retainProviderSessionId(client.getSessionId());
      providerSessionId = this.providerSessionId;
      this.args.onContextReader?.(null);
      await client.disconnect().catch((error: unknown) => {
        requestContext.log(logger, 'warn', 'local.subagent.disconnect_failed', {
          runId,
          adapterId: config.adapterId,
          error,
        });
      });
      await boundary?.dispose();
    }

    return {
      assistantCompleted,
      outputText: lastAssistantText,
      ...(contextReading !== undefined ? { contextReading } : {}),
      ...(budgetGuard?.isExhausted ? { budgetExhausted: true } : {}),
      ...(providerSessionId ? { providerSessionId } : {}),
      usage: this.usageMeter.read(this.args.session.provider),
    };
  }

  private async executeCodex(input: {
    session: AgenticSession;
    config: SubagentConfig;
    prompt: string;
    cwd: string;
    delivery: PlatformPromptFreshDelivery;
    mcpServers: Record<string, unknown>;
    allowedMcpTools: readonly string[];
    allowedBuiltinSet: ReadonlySet<string>;
    submissionAllowedTools: readonly string[];
    submissionAllowedSet: ReadonlySet<string>;
    touchedFiles: readonly string[];
    touchedFilesSet: ReadonlySet<string>;
    allowedRepoRoots: ReadonlySet<string>;
    enforceWorkspaceContainment: boolean;
    readOnlyFilesystem: boolean;
    onAgentOutput: AgentOutputHandler;
    logger: ServerLogger;
    signal?: AbortSignal | undefined;
    budgetGuard: TokenBudgetGuard | null;
    runId: string;
    model?: string | undefined;
    reasoningEffort?: LocalReasoningEffort | undefined;
    fastMode?: boolean | undefined;
    emitNormalizedEvents: boolean;
    countsForContext: boolean;
  }): Promise<SubAgentResult> {
    const {
      session,
      config,
      prompt,
      cwd,
      delivery,
      mcpServers,
      allowedMcpTools,
      allowedBuiltinSet,
      submissionAllowedTools,
      submissionAllowedSet,
      touchedFiles,
      touchedFilesSet,
      allowedRepoRoots,
      enforceWorkspaceContainment,
      readOnlyFilesystem,
      onAgentOutput,
      logger,
      signal,
      budgetGuard,
      runId,
      model,
      reasoningEffort,
      fastMode,
      emitNormalizedEvents,
      countsForContext,
    } = input;

    const platformEntry = toPlatformMcpEntry(mcpServers[MCP_SERVER_NAME]);
    const platformMcpConfig = platformEntry ? toCodexPlatformMcpConfig(platformEntry) : null;
    const submissionConfig = (() => {
      for (const [serverName, serverEntry] of Object.entries(mcpServers)) {
        if (serverName === MCP_SERVER_NAME) continue;
        const converted = toCodexSubmissionMcpConfig(serverName, serverEntry);
        if (converted) return converted;
      }
      return null;
    })();
    const codexPermissionPlan: CodexPermissionPlan =
      readOnlyFilesystem || config.codexSandboxMode === 'read-only'
        ? {
            sandboxMode: 'read-only',
            cwd,
            allowedRepositoryRoots: [...allowedRepoRoots],
            extraWritableDirs: [],
          }
        : enforceWorkspaceContainment
          ? await resolveCodexPermissionPlan({
              cwd,
              allowedRepositoryRoots: [...allowedRepoRoots],
              enforceWorkspaceContainment: true,
            })
          : {
              sandboxMode: 'workspace-write',
              cwd,
              allowedRepositoryRoots: [...allowedRepoRoots],
              extraWritableDirs: [],
            };
    const mcpConfig = mergeCodexMcpConfigs([platformMcpConfig, submissionConfig]);
    const baseCodexConfig = applyCodexSessionReviewerPolicy(
      codexPermissionPlan.workspaceWriteConfig
        ? applyCodexWorkspaceContainment(mcpConfig, codexPermissionPlan.workspaceWriteConfig)
        : mcpConfig,
      codexPermissionPlan.sandboxMode,
    );
    const toolFree =
      config.mcpAllowedTools.length === 0 &&
      config.builtinAllowedTools.length === 0 &&
      config.submissionTools === 'none';
    const codexConfig =
      session.inert || toolFree || config.mcpOnly
        ? {
            ...baseCodexConfig,
            features: CODEX_MCP_ONLY_FEATURE_OVERRIDES,
            ...(config.mcpOnly ? { web_search: 'disabled' } : {}),
            ...(toolFree ? { mcp_servers: {}, web_search: 'disabled' } : {}),
          }
        : baseCodexConfig;
    const allowedMcpToolNames = new Set([...allowedMcpTools, ...submissionAllowedTools]);
    const client = new CodexSdkClient();
    this.exposeContext(client);
    let latestTokenUsage: CodexSdkTokenUsage | null = null;
    const normalizationConfig = loadProviderEventNormalizationConfig();
    let bufferedAssistantText = '';
    let lastAssistantText = '';
    let assistantCompleted = false;
    let contextReading: SubAgentContextReading | null | undefined;
    let providerSessionId: string | undefined;
    let firstProviderEventReceived = false;
    let lastProcessingKind: ProviderPhase | null = null;

    const emit = (event: {
      source: 'provider' | 'local';
      eventType: string;
      timestamp: string;
      sessionId: string | null;
      agentId: string | null;
      payload: Record<string, unknown>;
    }): void => {
      onAgentOutput({ event });
    };

    const emitProcessingStatus = (
      inputStatus: {
        kind: 'loading.update';
        loadingText: string;
        phase: ProviderPhase;
      },
      sessionId: string | null,
    ): void => {
      emit({
        source: 'local',
        eventType: 'processing_status',
        timestamp: new Date().toISOString(),
        sessionId,
        agentId: CODEX_AGENT_ID,
        payload: inputStatus,
      });
    };

    const submitClientResponse = (
      rawRequestId: string | number,
      accepted: boolean,
      kind: 'mcp_elicitation' | 'approval',
    ): void => {
      const response =
        kind === 'mcp_elicitation'
          ? {
              action: accepted ? 'accept' : 'decline',
              content: null,
              _meta: null,
            }
          : { decision: accepted ? 'accept' : 'decline' };
      client.submitClientResponse(rawRequestId, response);
    };

    const decideCodexServerRequest = async (
      request: CodexSdkServerRequest,
    ): Promise<{ accepted: boolean; kind: 'mcp_elicitation' | 'approval'; reason?: string }> => {
      if (toolFree) {
        return {
          accepted: false,
          kind: request.method === CODEX_MCP_ELICITATION_METHOD ? 'mcp_elicitation' : 'approval',
        };
      }
      if (request.method === CODEX_MCP_ELICITATION_METHOD) {
        const tool = readMcpElicitationTool(request);
        if (tool.qualifiedToolName && allowedMcpToolNames.has(tool.qualifiedToolName)) {
          return { accepted: true, kind: 'mcp_elicitation' };
        }
        if (tool.serverName && HEYHEY_MCP_SERVER_NAMES.has(tool.serverName)) {
          return {
            accepted: false,
            kind: 'mcp_elicitation',
            reason: `MCP tool ${tool.qualifiedToolName ?? '(unknown)'} is not in the subagent allowlist.`,
          };
        }
        return {
          accepted: false,
          kind: 'mcp_elicitation',
          reason: 'External MCP elicitations are not supported for ephemeral subagents.',
        };
      }

      // A read-only sandbox must never be upgraded by an approval request.
      // Normal inspection/check commands execute inside it without escalation.
      if (codexPermissionPlan.sandboxMode === 'read-only') {
        return {
          accepted: false,
          kind: 'approval',
          reason: 'This subagent cannot authorize filesystem writes or sandbox escalation.',
        };
      }

      if (!config.decidePermission) {
        if (
          request.method === 'applyPatchApproval' ||
          request.method === 'item/fileChange/requestApproval'
        ) {
          return {
            accepted: allowedBuiltinSet.has('Edit') || allowedBuiltinSet.has('Write'),
            kind: 'approval',
          };
        }
        if (
          request.method === 'execCommandApproval' ||
          request.method === 'item/commandExecution/requestApproval'
        ) {
          return { accepted: allowedBuiltinSet.has('Bash'), kind: 'approval' };
        }
        return {
          accepted: false,
          kind: 'approval',
          reason: `Unsupported Codex request ${request.method}.`,
        };
      }

      if (
        request.method === 'execCommandApproval' ||
        request.method === 'item/commandExecution/requestApproval'
      ) {
        const params = request.params ?? {};
        const bashInput = codexCommandToBashInput(params);
        if (!bashInput) {
          return {
            accepted: false,
            kind: 'approval',
            reason: 'Bash command approval missing command.',
          };
        }
        const decision = await config.decidePermission({
          toolName: 'Bash',
          input: bashInput,
          touchedFiles,
          touchedFilesSet,
          allowedRepoRoots,
          logger,
          runId,
        });
        return {
          accepted: decision.behavior === 'allow',
          kind: 'approval',
          ...(decision.behavior === 'deny' ? { reason: decision.message } : {}),
        };
      }

      if (
        request.method === 'applyPatchApproval' ||
        request.method === 'item/fileChange/requestApproval'
      ) {
        return {
          accepted: false,
          kind: 'approval',
          reason: 'File-change approvals are not permitted by this subagent policy.',
        };
      }

      return {
        accepted: false,
        kind: 'approval',
        reason: `Unsupported Codex request ${request.method}.`,
      };
    };

    client.onEvent((event: CodexSdkEvent) => {
      const eventTimestamp = new Date().toISOString();
      const fallbackSessionId = client.getSessionId();
      // A provider abort can clear the client's identity before rejecting.
      this.retainProviderSessionId(fallbackSessionId);
      if (this.args.usageExecution) {
        this.args.usageExecution.providerSessionId = fallbackSessionId;
        this.args.usageExecution.usage = this.usageMeter.read(this.args.session.provider);
      }

      const normalized = mapCodexEvent({
        provider: 'codex',
        runId,
        eventType: event.method,
        timestamp: eventTimestamp,
        sessionId: fallbackSessionId,
        agentId: CODEX_AGENT_ID,
        rawEvent: event.params ?? {},
        config: normalizationConfig,
      });
      this.usageMeter.recordToolIds(
        (normalized.facts?.toolUses ?? []).map((tool) => tool.toolUseId),
      );
      if (this.args.usageExecution) {
        this.args.usageExecution.usage = this.usageMeter.read(this.args.session.provider);
      }
      const payloadSessionId = normalized.payload['session_id'];
      const sessionIdForEmit =
        typeof payloadSessionId === 'string' ? payloadSessionId : fallbackSessionId;
      if (emitNormalizedEvents) {
        emit({
          source: 'provider',
          eventType: normalized.resolvedEventType ?? event.method,
          timestamp: eventTimestamp,
          sessionId: sessionIdForEmit,
          agentId: CODEX_AGENT_ID,
          payload: normalized.payload,
        });
      }

      if (normalized.assistantText && normalized.assistantText.kind === 'text') {
        if (normalized.assistantText.isFinal) {
          bufferedAssistantText = normalized.assistantText.text;
        } else if (normalized.assistantText.text.length > bufferedAssistantText.length) {
          bufferedAssistantText = normalized.assistantText.text;
        }
      }
      if (normalized.assistantTextDelta) {
        bufferedAssistantText += normalized.assistantTextDelta;
      }

      if (!firstProviderEventReceived) {
        firstProviderEventReceived = true;
        lastProcessingKind = 'thinking';
        emitProcessingStatus(
          { kind: 'loading.update', loadingText: 'Thinking...', phase: 'thinking' },
          sessionIdForEmit,
        );
      }
      if (normalized.assistantText && lastProcessingKind !== 'writing') {
        lastProcessingKind = 'writing';
        emitProcessingStatus(
          { kind: 'loading.update', loadingText: 'Writing response...', phase: 'writing' },
          sessionIdForEmit,
        );
      } else if (
        !normalized.assistantText &&
        !normalized.isTerminal &&
        lastProcessingKind !== 'thinking'
      ) {
        lastProcessingKind = 'thinking';
        emitProcessingStatus(
          { kind: 'loading.update', loadingText: 'Thinking...', phase: 'thinking' },
          sessionIdForEmit,
        );
      }

      if (normalized.isTerminal) {
        assistantCompleted = true;
        if (bufferedAssistantText.length > 0) {
          lastAssistantText = bufferedAssistantText;
          emit({
            source: 'provider',
            eventType: 'agent_output',
            timestamp: eventTimestamp,
            sessionId: sessionIdForEmit,
            agentId: CODEX_AGENT_ID,
            payload: {
              messageType: 'assistant',
              summary: bufferedAssistantText,
              taskComplete: true,
            },
          });
          bufferedAssistantText = '';
        }
      }
    });

    // Codex reports cumulative thread totals, so each update replaces the last.
    client.onTokenUsage((usage) => {
      latestTokenUsage = usage;
      this.usageMeter.recordUsage(usage);
      if (this.args.usageExecution) {
        this.args.usageExecution.usage = this.usageMeter.read(this.args.session.provider);
      }
      if (usage.inputTokens !== null && usage.outputTokens !== null) {
        budgetGuard?.record(
          usage.inputTokens + (usage.cacheReadInputTokens ?? 0) + usage.outputTokens,
        );
      }
    });

    client.onServerRequest((request: CodexSdkServerRequest) => {
      void (async () => {
        const decision = await decideCodexServerRequest(request);
        if (!decision.accepted) {
          requestContext.log(logger, 'warn', 'local.subagent.codex.permission.denied', {
            runId,
            adapterId: config.adapterId,
            method: request.method,
            rawRequestId: request.id,
            reason: decision.reason ?? null,
          });
        }
        submitClientResponse(request.id, decision.accepted, decision.kind);
      })().catch((error: unknown) => {
        requestContext.log(logger, 'error', 'local.subagent.codex.permission.failed', {
          runId,
          adapterId: config.adapterId,
          method: request.method,
          rawRequestId: request.id,
          error,
        });
      });
    });

    const composedPrompt =
      delivery.mode === PLATFORM_PROMPT_DELIVERY_MODE.INITIAL_PREFIX
        ? delivery.prefixedFirstTurnInput
        : delivery.firstTurnInput;

    emit({
      source: 'provider',
      eventType: 'run_started',
      timestamp: new Date().toISOString(),
      sessionId: session.agentic_session_id,
      agentId: CODEX_AGENT_ID,
      payload: {
        prompt,
        adapterId: config.adapterId,
        providerStartupInput: {
          prompt: composedPrompt,
          systemPrompt:
            delivery.mode === PLATFORM_PROMPT_DELIVERY_MODE.BASE_INSTRUCTIONS
              ? delivery.baseInstructions
              : null,
        },
      },
    });

    requestContext.log(logger, 'debug', 'local.subagent.codex.started', {
      runId,
      adapterId: config.adapterId,
      projectId: session.contextMetadata?.projectId,
      conversationId: session.conversationId,
      touchedFileCount: touchedFiles.length,
      allowedMcpToolCount: allowedMcpTools.length,
      submissionAllowedToolCount: submissionAllowedSet.size,
      workspaceContainmentEnforced: enforceWorkspaceContainment,
      cwd: codexPermissionPlan.cwd,
      requestedCwd: cwd,
      launchServiceId: session.launchServiceId ?? null,
      services: session.services ?? [],
      allowedRepositoryRoots: codexPermissionPlan.allowedRepositoryRoots,
      extraWritableDirs: codexPermissionPlan.extraWritableDirs,
      platformPromptDeliveryMode: delivery.mode,
      reviewer: codexPermissionPlan.sandboxMode === 'read-only' ? 'user' : 'user-configured',
    });

    let boundary: RunWorkspaceWriteBoundary | undefined;
    try {
      emitProcessingStatus(
        { kind: 'loading.update', loadingText: 'Starting...', phase: 'starting' },
        client.getSessionId(),
      );

      if (enforceWorkspaceContainment && usesSharedSandbox('codex')) {
        boundary = await createChildBoundary({
          provider: 'codex',
          session,
          cwd: codexPermissionPlan.cwd,
          roots: allowedRepoRoots,
          logger,
        });
      }
      const executor = await boundary?.codexExecutorConnection(
        process.env,
        codexPermissionPlan.sandboxMode === 'read-only',
      );
      // Codex's own sandbox goes off only once its executor is running in the shared one.
      const providerSandbox = executor ? 'danger-full-access' : codexPermissionPlan.sandboxMode;

      await client.startSession(
        {
          prompt: composedPrompt,
          ...(delivery.mode === PLATFORM_PROMPT_DELIVERY_MODE.BASE_INSTRUCTIONS
            ? { baseInstructions: delivery.baseInstructions }
            : {}),
          cwd: codexPermissionPlan.cwd,
          ...(toolFree || session.inert || config.mcpOnly ? { disableMcpServers: true } : {}),
          ...(providerSandbox ? { sandbox: providerSandbox } : {}),
          ...(executor ? { executor } : {}),
          ...(codexPermissionPlan.extraWritableDirs.length > 0
            ? { extraWritableDirs: codexPermissionPlan.extraWritableDirs }
            : {}),
          ...(model ? { model } : {}),
          ...(codexConfig ? { config: codexConfig } : {}),
          ...(reasoningEffort ? { effort: reasoningEffort } : {}),
          ...(fastMode === undefined ? {} : { serviceTier: fastMode ? 'priority' : 'default' }),
        },
        signal ? { signal } : undefined,
      );
      if (latestTokenUsage) {
        this.usageMeter.recordUsage(latestTokenUsage);
      }
    } catch (error) {
      if (!budgetGuard?.isExhausted) {
        requestContext.log(logger, 'error', 'local.subagent.codex.failed', {
          runId,
          adapterId: config.adapterId,
          error,
        });
        throw error;
      }
    } finally {
      client.onEvent(null);
      client.onServerRequest(null);
      client.onTokenUsage(null);
      if (budgetGuard?.isExhausted && lastAssistantText.length === 0) {
        lastAssistantText = bufferedAssistantText;
      }
      if (bufferedAssistantText.length > 0) {
        emit({
          source: 'provider',
          eventType: 'agent_output',
          timestamp: new Date().toISOString(),
          sessionId: session.agentic_session_id,
          agentId: CODEX_AGENT_ID,
          payload: { messageType: 'assistant', summary: bufferedAssistantText },
        });
      }
      emit({
        source: 'local',
        eventType: 'run_completed',
        timestamp: new Date().toISOString(),
        sessionId: session.agentic_session_id,
        agentId: null,
        payload: assistantCompleted ? {} : { status: 'error' },
      });
      if (countsForContext) {
        contextReading = await readChildContext({
          client,
          logger,
          runId,
          adapterId: config.adapterId,
        });
      }
      this.retainProviderSessionId(client.getSessionId());
      providerSessionId = this.providerSessionId;
      this.args.onContextReader?.(null);
      await client.disconnect().catch((error: unknown) => {
        requestContext.log(logger, 'warn', 'local.subagent.codex.disconnect_failed', {
          runId,
          adapterId: config.adapterId,
          error,
        });
      });
      await boundary?.dispose();
    }

    return {
      assistantCompleted,
      outputText: lastAssistantText,
      ...(contextReading !== undefined ? { contextReading } : {}),
      ...(budgetGuard?.isExhausted ? { budgetExhausted: true } : {}),
      ...(providerSessionId ? { providerSessionId } : {}),
      usage: this.usageMeter.read(this.args.session.provider),
    };
  }
}
