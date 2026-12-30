import {
  runAttachmentImageLabel,
  type RunAttachmentContent,
} from '../../shared/runtime/utils/run-attachment-format';
/**
 * Claude Code SDK Client.
 *
 * Spawns `claude` with stream-json I/O and communicates via stdin/stdout
 * using JSON lines. Manages process lifecycle and exposes startSession(),
 * continueSession(), and onEvent() for driving interactive sessions.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import { logClaudeLaunch } from './claude-launch-diagnostics';
import { stripCredentialEnvironment } from './credential-environment';
import {
  toolExecutionHookSettings,
  type ToolExecutionCommandHook,
  type ToolExecutionHookLaunch,
} from '../tool-execution-hooks';

import {
  contextDataSchema,
  usageDataSchema,
  type ContextData,
  type UsageData,
} from './controlRequestSchemas';

export type { UsageData, UsageWindow } from './controlRequestSchemas';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ClaudeCodeSessionConfig {
  /** Explicit launch choice, overriding any saved Claude fast-mode preference. */
  fastMode: boolean;
  toolExecutionHooks?: ToolExecutionHookLaunch | undefined;
  /** Starts the process without git or GitHub credentials in its environment. */
  withoutGitCredentials?: boolean | undefined;
  attachments?: readonly RunAttachmentContent[] | undefined;
  prompt: string;
  cwd: string;
  permissionMode?: ('default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto') | undefined;
  /**
   * Tools that must always reach the permission callback, whatever the
   * permission mode decides on its own. Emitted as `permissions.ask` rules.
   */
  alwaysAskTools?: readonly string[] | undefined;
  model?: string | undefined;
  /**
   * Reasoning effort id passed as --effort to the Claude CLI. It is one of the
   * `supportedEffortLevels` Claude reported for the model, passed through as-is.
   */
  reasoningEffort?: string | undefined;
  mcpServers?: Record<string, unknown> | undefined;
  /**
   * Longest MCP tool call to wait for, for sessions with tools that wait on a person or long work.
   * Claude otherwise ends every MCP tool call after 60 seconds. Its only setting that works for
   * `--mcp-config` servers is the process-wide `MCP_TOOL_TIMEOUT`, so this applies to every server.
   */
  mcpToolTimeoutMs?: number | undefined;
  allowedTools?: string[] | undefined;
  /** Ignore MCP servers from user and project configuration. */
  strictMcpConfig?: boolean;
  /**
   * Structural allowlist for the agent's built-in tool surface, passed as
   * `--tools <names...>` to the Claude CLI. When set, the agent's built-in
   * tools are restricted to exactly this list — every other built-in (Edit,
   * Write, NotebookEdit, …) is structurally absent, not just denied at
   * permission time. Use for sessions that must be read-only by construction
   * rather than by prompt discipline. Distinct from `allowedTools`: that is a
   * pre-approval list (anything in it skips the permission prompt); this is a
   * tool-surface restriction (anything NOT in it is unreachable).
   */
  builtinTools?: string[] | undefined;
  /** Full replacement for the provider default system prompt. */
  systemPrompt?: string | undefined;
  appendSystemPrompt?: string | undefined;
  /** When set, passes --resume <id> to restore a previous conversation. */
  resumeSessionId?: string | undefined;
  /** Repository write boundary enforced for the entire Claude process tree. */
  workspaceContainment?: ClaudeCodeWorkspaceContainment | undefined;
}

type ClaudeCodeSandboxFilesystemSettings = {
  readonly allowWrite: readonly string[];
  readonly denyWrite?: readonly string[];
  readonly allowRead?: readonly string[] | undefined;
};

type ClaudeCodeSandboxNetworkSettings = {
  readonly allowAllUnixSockets: true;
  readonly allowLocalBinding: true;
};

/**
 * Claude's native sandbox, used where Claude has not moved to Hey Hey's shared
 * one. Always enabled and fail-closed: the turn fails if the sandbox cannot
 * start, and Bash can never fall back to running unsandboxed.
 */
export type ClaudeCodeSandboxSettings = {
  readonly enabled: true;
  readonly failIfUnavailable: true;
  readonly allowUnsandboxedCommands: false;
  readonly excludedCommands?: readonly string[] | undefined;
  readonly filesystem: ClaudeCodeSandboxFilesystemSettings;
  readonly network?: ClaudeCodeSandboxNetworkSettings | undefined;
};

export interface ClaudeCodeWorkspaceContainment {
  readonly additionalDirectories: readonly string[];
  readonly settings: {
    /** Off only when `environment` makes Claude run its commands in the shared sandbox. */
    readonly sandbox: ClaudeCodeSandboxSettings | { readonly enabled: false };
    readonly permissions?: { readonly allow: readonly string[] } | undefined;
    readonly disableAllHooks?: false | undefined;
    readonly env?: Readonly<Record<string, string>> | undefined;
  };
  readonly settingSources: readonly string[];
  readonly environment?: Readonly<Record<string, string>> | undefined;
  /** Checks where a file tool writes, even when a saved rule already allows the tool. */
  readonly fileToolHook?: ToolExecutionCommandHook | undefined;
  /** An existing folder no command can write, for files Claude reads at launch. */
  readonly launchDirectory?: string | undefined;
}

const resultEventSchema = z
  .object({
    type: z.literal('result'),
    subtype: z.string().optional(),
    is_error: z.boolean().optional(),
    num_turns: z.number().optional(),
    result: z.unknown().optional(),
    errors: z.array(z.string()).optional(),
    session_id: z.string().optional(),
  })
  .passthrough();

/**
 * Outcome of one Claude turn, classified from its `result` event. A result
 * with `is_error === true` or a `subtype` other than `success` is a failed
 * turn, never a successful empty one.
 */
export type ClaudeCodeTurnResult =
  | {
      readonly ok: true;
      readonly subtype: 'success';
      readonly numTurns: number | null;
      readonly sessionId: string | null;
    }
  | {
      readonly ok: false;
      readonly subtype: string | null;
      readonly numTurns: number | null;
      readonly sessionId: string | null;
      readonly errors: readonly string[];
      /** Human-readable failure text for surfacing on the turn. */
      readonly errorText: string;
    };

export const classifyClaudeCodeResult = (event: ClaudeCodeSdkEvent): ClaudeCodeTurnResult => {
  const parsed = resultEventSchema.safeParse(event);
  if (!parsed.success) {
    return {
      ok: false,
      subtype: typeof event.subtype === 'string' ? event.subtype : null,
      numTurns: null,
      sessionId: typeof event.session_id === 'string' ? event.session_id : null,
      errors: [],
      errorText: 'Claude returned a malformed result event',
    };
  }
  const result = parsed.data;
  const numTurns = result.num_turns ?? null;
  const sessionId = result.session_id ?? null;
  if (result.is_error !== true && result.subtype === 'success') {
    return { ok: true, subtype: 'success', numTurns, sessionId };
  }
  const errors = result.errors ?? [];
  const errorText =
    errors.length > 0
      ? errors.join('\n')
      : typeof result.result === 'string' && result.result.length > 0
        ? result.result
        : `Claude run failed (subtype=${result.subtype ?? 'unknown'})`;
  return {
    ok: false,
    subtype: result.subtype ?? null,
    numTurns,
    sessionId,
    errors,
    errorText,
  };
};

export type ClaudeCodeSdkEvent = {
  type: string;
  subtype?: string | undefined;
  session_id?: string | undefined;
  [key: string]: unknown;
};

export type ClaudeCodeEventHandler = (event: ClaudeCodeSdkEvent) => void;

export type ClaudeCodePermissionResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

export type ClaudeCodePermissionHandler = (
  toolName: string,
  input: unknown,
) => Promise<ClaudeCodePermissionResult>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SIGTERM_GRACE_MS = 3_000;

// Upper bound on how long {@link ClaudeCodeSdkClient.compact} waits for the
// CLI's `compact_boundary` event after submitting `/compact` over stdin. Bounded
// because compaction runs inside the child's model loop — a wedged provider
// must not let the request hang forever.
const COMPACT_DEFAULT_TIMEOUT_MS = 5 * 60_000;

/** Raises Claude's MCP tool-call timeout to `timeoutMs`, keeping a longer one the user set. */
function mcpToolTimeoutEnvironment(
  inherited: NodeJS.ProcessEnv,
  timeoutMs: number | undefined,
): NodeJS.ProcessEnv {
  if (timeoutMs === undefined) {
    return {};
  }

  const userTimeoutMs = Number(inherited['MCP_TOOL_TIMEOUT']);
  if (Number.isFinite(userTimeoutMs) && userTimeoutMs >= timeoutMs) {
    return {};
  }
  return { MCP_TOOL_TIMEOUT: String(timeoutMs) };
}

/** Pending compact() wait exceeded its bounded timeout. */
export class CompactTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Compact request timed out after ${String(timeoutMs)}ms`);
    this.name = 'CompactTimeoutError';
  }
}

// ---------------------------------------------------------------------------
// Outbound control_request errors
// ---------------------------------------------------------------------------

/** Base class for failures producing or completing an outbound control_request. */
export class ControlRequestError extends Error {
  constructor(
    message: string,
    readonly subtype: string,
  ) {
    super(message);
    this.name = 'ControlRequestError';
  }
}

/** The CLI returned a control_response with subtype === "error". */
export class ControlRequestRemoteError extends ControlRequestError {
  constructor(message: string, subtype: string) {
    super(message, subtype);
    this.name = 'ControlRequestRemoteError';
  }
}

/** The response payload failed zod validation at the SDK boundary. */
export class ControlRequestSchemaError extends ControlRequestError {
  constructor(
    message: string,
    subtype: string,
    readonly issues: ZodError['issues'],
  ) {
    super(message, subtype);
    this.name = 'ControlRequestSchemaError';
  }
}

/**
 * Pending request was rejected because the child process went away: a
 * deliberate disconnect(), the process exiting on its own, or a spawn error.
 * `reason` says which, so the failure is diagnosable from the error alone.
 */
export class ControlRequestDisconnectedError extends ControlRequestError {
  constructor(
    subtype: string,
    readonly reason?: string,
  ) {
    super(
      `Control request "${subtype}" aborted: client disconnected${reason ? ` (${reason})` : ''}`,
      subtype,
    );
    this.name = 'ControlRequestDisconnectedError';
  }
}

/** Pending request was rejected because the abort signal fired. */
export class ControlRequestAbortedError extends ControlRequestError {
  constructor(
    subtype: string,
    readonly reason?: string,
  ) {
    super(`Control request "${subtype}" aborted${reason ? ` (${reason})` : ''}`, subtype);
    this.name = 'ControlRequestAbortedError';
  }
}

// How much recent stderr each child keeps for diagnosing an unexpected exit.
const STDERR_TAIL_CHARS = 2_000;

interface PendingControlRequest {
  subtype: string;
  sentAt: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface PendingCompactRequest {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class ClaudeCodeSdkClient {
  private commandOverride: string | null = null;
  private sessionId: string | null = null;
  private eventHandler: ClaudeCodeEventHandler | null = null;
  private permissionHandler: ClaudeCodePermissionHandler | null = null;
  private process: ChildProcess | null = null;
  private readline: ReadlineInterface | null = null;
  private pendingResolve: ((value: ClaudeCodeTurnResult) => void) | null = null;
  private pendingReject: ((reason: Error) => void) | null = null;
  private pendingPermissionAbort: AbortController | null = null;
  private activeAbortCleanup: (() => void) | null = null;
  private launchFilesDir: string | null = null;
  private pendingControlRequests = new Map<string, PendingControlRequest>();
  private pendingCompactRequests: Array<PendingCompactRequest> = [];
  private processStartedAt = 0;
  private stderrTail = '';

  setCommand(command: string): void {
    this.commandOverride = command;
  }

  getSessionId(): string | null {
    return this.sessionId;
  }

  onEvent(handler: ClaudeCodeEventHandler | null): void {
    this.eventHandler = handler;
  }

  onPermissionRequest(handler: ClaudeCodePermissionHandler | null): void {
    this.permissionHandler = handler;
  }

  async startSession(
    config: ClaudeCodeSessionConfig,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<ClaudeCodeTurnResult> {
    if (this.process) {
      throw new Error('Session already active. Call disconnect() first.');
    }

    this.sessionId = null;
    this.spawnProcess(config, 'turn');
    this.setupReadline();
    this.setupSignalHandler(options?.signal);

    const userMessage = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: claudeTurnContent(config.prompt, config.attachments),
      },
    });
    this.process!.stdin!.write(userMessage + '\n');

    return this.waitForResult();
  }

  /**
   * Connect to a session for read-only control requests without running a
   * turn. Spawns the CLI (typically with `resumeSessionId` set) and wires up
   * stdout/abort handling, but sends no user message — so the model never
   * produces a (billable) response.
   *
   * It deliberately does NOT wait for the `system/init` event: the CLI does
   * not emit `init` until it receives its first stdin line, and a control
   * request like {@link getContextUsage} provides exactly that. Waiting for
   * `init` here without writing anything would deadlock. Control requests
   * don't need the session id, so the caller can issue {@link getContextUsage}
   * immediately after this resolves, then must call {@link disconnect}.
   */
  async connectForControl(
    config: ClaudeCodeSessionConfig,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<void> {
    if (this.process) {
      throw new Error('Session already active. Call disconnect() first.');
    }

    this.sessionId = null;
    this.spawnProcess(config, 'control');
    this.setupReadline();
    this.setupSignalHandler(options?.signal);
  }

  async continueSession(
    prompt: string,
    options?: {
      signal?: AbortSignal | undefined;
      attachments?: readonly RunAttachmentContent[] | undefined;
    },
  ): Promise<ClaudeCodeTurnResult> {
    if (!this.process) {
      throw new Error('No active session. Call startSession() first.');
    }
    if (!this.sessionId) {
      throw new Error('No session ID captured. Cannot continue.');
    }

    this.setupSignalHandler(options?.signal);

    const userMessage = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: claudeTurnContent(prompt, options?.attachments),
      },
    });
    this.process.stdin!.write(userMessage + '\n');

    return this.waitForResult();
  }

  /**
   * Ask the running CLI for its current context-window breakdown.
   *
   * Sends a `get_context_usage` control_request over stdin and resolves with
   * the parsed payload once the CLI replies with a matching control_response.
   * The payload is validated against the generated ContextData shape at
   * the SDK boundary — runner consumers can flow the returned value straight
   * into the OpenAPI response.
   */
  async getContextUsage(): Promise<ContextData> {
    if (!this.process) {
      throw new Error('No active session. Call startSession() first.');
    }

    const raw = await this.sendControlRequest('get_context_usage', {});
    return parseControlResponse('get_context_usage', contextDataSchema, raw);
  }

  /**
   * Ask the CLI for the structured `/usage` data, including claude.ai plan
   * rate-limit utilization. Sent with `skip_behaviors: true` so the CLI skips
   * its local transcript scan — callers here only need the plan limits.
   *
   * Rejects with {@link ControlRequestRemoteError} when the CLI refuses (e.g.
   * "get_usage is not supported in this context") and with
   * {@link ControlRequestSchemaError} when the experimental reply shape drifts.
   * Works after {@link connectForControl} as well as during a session.
   */
  async getUsage(): Promise<UsageData> {
    if (!this.process) {
      throw new Error('No active session. Call startSession() first.');
    }

    const raw = await this.sendControlRequest('get_usage', {
      skip_behaviors: true,
    });
    return parseControlResponse('get_usage', usageDataSchema, raw);
  }

  /**
   * Submit `/compact` to the running CLI and wait for the `compact_boundary`
   * provider event that marks the rewritten history boundary.
   *
   * Unlike {@link getContextUsage}, compaction isn't a control_request — the
   * CLI handles `/compact` as a slash command on a regular user message and
   * signals completion via the next `compact_boundary` event on stdout. The
   * promise resolves on that boundary, rejects with {@link CompactTimeoutError}
   * if it doesn't arrive within `timeoutMs`, and rejects with
   * {@link ControlRequestDisconnectedError}/{@link ControlRequestAbortedError}
   * (subtype `"compact"`) when the client is torn down or aborted mid-flight.
   */
  async compact(options?: { timeoutMs?: number | undefined }): Promise<void> {
    if (!this.process) {
      throw new Error('No active session. Call startSession() first.');
    }
    if (!this.process.stdin?.writable) {
      throw new Error('Cannot compact: child stdin not writable');
    }

    const timeoutMs = options?.timeoutMs ?? COMPACT_DEFAULT_TIMEOUT_MS;

    return new Promise<void>((resolve, reject) => {
      const pending: PendingCompactRequest = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.removePendingCompact(pending);
          reject(new CompactTimeoutError(timeoutMs));
        }, timeoutMs),
      };
      this.pendingCompactRequests.push(pending);

      const userMessage = JSON.stringify({
        type: 'user',
        message: { role: 'user', content: '/compact' },
      });
      this.process!.stdin!.write(userMessage + '\n');
    });
  }

  async disconnect(): Promise<void> {
    // A deliberate disconnect ends the session: the child process is gone and
    // its provider session is no longer resumable through this client, so
    // getSessionId() must report null. (Unexpected process exit/error routes
    // through cleanup() instead, which keeps the last-known id for diagnostics.)
    // Callers that need the id being torn down — the mcp-headers-stale recycle
    // path and the runner's per-Turn discard — read it before calling here.
    this.sessionId = null;

    const proc = this.process;
    if (!proc) return;

    // Name the caller when a disconnect cuts off an in-flight control request,
    // so a log line shows which teardown (Turn-end discard, abort, resume
    // cleanup) ended it.
    const pendingControl = this.describePendingControlRequests();
    console.log(
      `[ClaudeCodeSdkClient] disconnect called: pid=${String(proc.pid)} uptimeMs=${this.uptimeMs()} pendingControlRequests=${pendingControl} hasPendingTurn=${Boolean(this.pendingReject)}`,
    );
    if (this.pendingControlRequests.size > 0) {
      console.warn(
        `[ClaudeCodeSdkClient] disconnect is cutting off pending control requests: pid=${String(proc.pid)} pending=${pendingControl} caller=${callerStack()}`,
      );
    }

    const reason = `disconnect() called, pid=${String(proc.pid)}`;
    this.rejectPending(new Error('Disconnected'));
    this.rejectPendingControlRequests(
      (subtype) => new ControlRequestDisconnectedError(subtype, reason),
      reason,
    );
    this.rejectPendingCompactRequests(() => new ControlRequestDisconnectedError('compact', reason));

    proc.kill('SIGTERM');

    const killed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, SIGTERM_GRACE_MS);

      proc.once('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });

    if (!killed) {
      console.warn(
        `[ClaudeCodeSdkClient] process ignored SIGTERM for ${String(SIGTERM_GRACE_MS)}ms, sending SIGKILL: pid=${String(proc.pid)}`,
      );
      proc.kill('SIGKILL');
    }

    this.cleanup();
  }

  // -- Private: spawning ----------------------------------------------------

  private buildArgs(config: ClaudeCodeSessionConfig): string[] {
    const args: string[] = [
      '-p',
      '--output-format',
      'stream-json',
      '--input-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
    ];

    if (this.permissionHandler) {
      args.push('--permission-prompt-tool', 'stdio');
    }

    if (config.permissionMode) {
      args.push('--permission-mode', config.permissionMode);
    }

    if (config.model) {
      args.push('--model', config.model);
    }

    if (config.reasoningEffort) {
      args.push('--effort', config.reasoningEffort);
    }

    if (config.mcpServers) {
      const configPath = this.writeLaunchFile(
        config,
        'mcp-servers.json',
        JSON.stringify({ mcpServers: config.mcpServers }),
      );
      args.push('--mcp-config', configPath);
    }

    if (config.strictMcpConfig) {
      args.push('--strict-mcp-config');
    }

    if (config.allowedTools && config.allowedTools.length > 0) {
      for (const tool of config.allowedTools) {
        args.push('--allowedTools', tool);
      }
    }

    if (config.builtinTools) {
      // `--tools` restricts the agent's built-in tool surface to exactly the
      // names that follow. An empty list means "disable all built-ins" — the
      // Claude CLI requires a literal "" to signal that, so the empty-array
      // case still emits the flag rather than being silently dropped.
      if (config.builtinTools.length === 0) {
        args.push('--tools', '');
      } else {
        args.push('--tools', ...config.builtinTools);
      }
    }

    // System prompts go through files: the platform prompt alone exceeds
    // Windows' 32,767-character command-line limit (spawn ENAMETOOLONG).
    if (config.systemPrompt) {
      args.push(
        '--system-prompt-file',
        this.writeLaunchFile(config, 'system-prompt.md', config.systemPrompt),
      );
    } else if (config.appendSystemPrompt) {
      args.push(
        '--append-system-prompt-file',
        this.writeLaunchFile(config, 'append-system-prompt.md', config.appendSystemPrompt),
      );
    }

    if (config.resumeSessionId) {
      args.push('--resume', config.resumeSessionId);
    }

    if (config.workspaceContainment) {
      for (const directory of config.workspaceContainment.additionalDirectories) {
        args.push('--add-dir', directory);
      }
      args.push('--setting-sources', config.workspaceContainment.settingSources.join(','));
    }

    const askTools = config.alwaysAskTools ?? [];
    const permissions = {
      ...config.workspaceContainment?.settings.permissions,
      ...(askTools.length > 0 ? { ask: [...askTools] } : {}),
    };
    const captureHooks = config.toolExecutionHooks
      ? toolExecutionHookSettings('claude', config.toolExecutionHooks.command)
      : {};
    const fileToolHook = config.workspaceContainment?.fileToolHook;
    const hooks = fileToolHook
      ? { ...captureHooks, PreToolUse: [fileToolHook, ...(captureHooks.PreToolUse ?? [])] }
      : captureHooks;
    // Given inline, Claude would copy these to a temp folder that commands can write.
    const settingsPath = this.writeLaunchFile(
      config,
      'settings.json',
      JSON.stringify({
        ...config.workspaceContainment?.settings,
        ...(Object.keys(permissions).length > 0 ? { permissions } : {}),
        fastMode: config.fastMode,
        ...(Object.keys(hooks).length > 0 ? { hooks } : {}),
      }),
    );
    args.push('--settings', settingsPath);
    return args;
  }

  /** Writes one launch input into this session's private directory, removed in cleanup(). */
  private writeLaunchFile(config: ClaudeCodeSessionConfig, name: string, content: string): string {
    this.launchFilesDir ??= mkdtempSync(
      join(config.workspaceContainment?.launchDirectory ?? tmpdir(), 'claude-launch-'),
    );
    const path = join(this.launchFilesDir, name);
    writeFileSync(path, content, 'utf8');
    return path;
  }

  private spawnProcess(config: ClaudeCodeSessionConfig, mode: 'turn' | 'control'): void {
    // Claude is spawned directly: its commands are sandboxed one by one (configured
    // through --settings and the environment), and it keeps sessions in
    // the user's normal Claude config directory so resumes outlive the CLI.
    const command = this.commandOverride ? process.execPath : 'claude';
    const args = this.commandOverride
      ? [this.commandOverride, ...this.buildArgs(config)]
      : this.buildArgs(config);

    const inherited = config.withoutGitCredentials
      ? stripCredentialEnvironment(process.env)
      : process.env;
    const env: NodeJS.ProcessEnv = {
      ...inherited,
      ...config.toolExecutionHooks?.environment,
      ...mcpToolTimeoutEnvironment(inherited, config.mcpToolTimeoutMs),
      ...config.workspaceContainment?.environment,
    };
    delete env['CLAUDECODE'];

    logClaudeLaunch('session', command, config.cwd, env);
    const proc = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: config.cwd,
      env,
    });
    this.process = proc;
    this.processStartedAt = Date.now();
    this.stderrTail = '';
    const startedAt = this.processStartedAt;
    console.log(
      `[ClaudeCodeSdkClient] process spawned: pid=${String(proc.pid)} mode=${mode} resumeSessionId=${config.resumeSessionId ?? 'none'} cwd=${config.cwd}`,
    );

    // Every stderr chunk is logged and the tail kept: when the child exits on
    // its own, its last words are the only record of why.
    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_CHARS);
      console.error(`[ClaudeCodeSdkClient] stderr: pid=${String(proc.pid)}`, text.trim());
    });

    // `close` (not `exit`) fires only after stdout has drained, so a final
    // error `result` written just before the process exits is classified by
    // handleLine instead of being replaced by "Process exited unexpectedly".
    // The identity guard keeps a late close from tearing down a newer process.
    proc.on('close', (code, signal) => {
      const current = this.process === proc;
      const uptimeMs = Date.now() - startedAt;
      console.log(
        `[ClaudeCodeSdkClient] process closed: pid=${String(proc.pid)} mode=${mode} code=${String(code)} signal=${String(signal)} uptimeMs=${String(uptimeMs)} deliberate=${String(!current)} pendingControlRequests=${current ? this.describePendingControlRequests() : 'n/a'} hasPendingTurn=${current && Boolean(this.pendingReject)}`,
      );
      if (!current) return;

      console.warn(
        `[ClaudeCodeSdkClient] process exited without disconnect(): pid=${String(proc.pid)} mode=${mode} code=${String(code)} signal=${String(signal)} uptimeMs=${String(uptimeMs)} stderrTail=${JSON.stringify(this.stderrTail.trim() || '<empty>')}`,
      );
      const reason = `process exited on its own, pid=${String(proc.pid)} code=${String(code)} signal=${String(signal)} after ${String(uptimeMs)}ms`;
      this.rejectPending(new Error(`Process exited unexpectedly (code=${String(code)})`));
      this.rejectPendingControlRequests(
        (subtype) => new ControlRequestDisconnectedError(subtype, reason),
        reason,
      );
      this.rejectPendingCompactRequests(
        () => new ControlRequestDisconnectedError('compact', reason),
      );
      this.cleanup();
    });

    proc.on('error', (err) => {
      console.error(
        `[ClaudeCodeSdkClient] process error: pid=${String(proc.pid)} mode=${mode} current=${String(this.process === proc)} error=${err.message}`,
      );
      if (this.process !== proc) return;
      const reason = `process error, pid=${String(proc.pid)}: ${err.message}`;
      this.rejectPending(new Error(`Process error: ${err.message}`));
      this.rejectPendingControlRequests(
        (subtype) => new ControlRequestDisconnectedError(subtype, reason),
        reason,
      );
      this.rejectPendingCompactRequests(
        () => new ControlRequestDisconnectedError('compact', reason),
      );
      this.cleanup();
    });
  }

  private uptimeMs(): string {
    return this.processStartedAt ? String(Date.now() - this.processStartedAt) : 'n/a';
  }

  private describePendingControlRequests(): string {
    if (this.pendingControlRequests.size === 0) {
      return 'none';
    }
    const now = Date.now();
    return Array.from(this.pendingControlRequests.entries())
      .map(([id, entry]) => `${entry.subtype}:${id}:${String(now - entry.sentAt)}ms`)
      .join(',');
  }

  // -- Private: reading -----------------------------------------------------

  private setupReadline(): void {
    if (!this.process?.stdout) return;

    this.readline = createInterface({
      input: this.process.stdout,
      crlfDelay: Infinity,
    });

    this.readline.on('line', (line: string) => {
      this.handleLine(line);
    });
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: ClaudeCodeSdkEvent;
    try {
      parsed = JSON.parse(trimmed) as ClaudeCodeSdkEvent;
    } catch {
      // A non-JSON stdout line is usually the CLI explaining why it is about to
      // exit (for example a resume it cannot perform), so keep it.
      console.warn(
        `[ClaudeCodeSdkClient] non-JSON stdout line: pid=${String(this.process?.pid)} line=${JSON.stringify(trimmed.slice(0, 500))}`,
      );
      return;
    }

    if (parsed.type === 'system' && parsed.subtype === 'init' && parsed.session_id) {
      this.sessionId = parsed.session_id;
    }

    if (parsed.type === 'control_request') {
      this.handleControlRequest(parsed);
      return;
    }

    if (parsed.type === 'control_response') {
      this.handleControlResponse(parsed);
      return;
    }

    if (parsed.type === 'control_cancel_request') {
      this.handleControlCancelRequest();
      return;
    }

    if (parsed.type === 'result') {
      console.log(
        `[ClaudeCodeSdkClient] result event received: hasPendingPermissionAbort=${Boolean(
          this.pendingPermissionAbort,
        )} pid=${String(this.process?.pid)} sessionId=${this.sessionId ?? 'none'} pendingControlRequests=${this.describePendingControlRequests()}`,
      );
      this.resolvePending(classifyClaudeCodeResult(parsed));
    }

    if (parsed.type === 'compact_boundary') {
      this.resolvePendingCompactRequests();
    }

    this.eventHandler?.(parsed);
  }

  // -- Private: control / permissions ---------------------------------------

  private handleControlRequest(event: ClaudeCodeSdkEvent): void {
    const request = event['request'] as Record<string, unknown> | undefined;
    if (!request || request['subtype'] !== 'can_use_tool') return;

    // request_id lives at the top level of the control_request event, not inside request
    const requestId = event['request_id'] as string;
    const toolName = request['tool_name'] as string;
    const toolInput = request['input'];

    console.log(
      `[ClaudeCodeSdkClient] control_request received: requestId=${requestId} tool=${toolName} hasHandler=${Boolean(
        this.permissionHandler,
      )} hasPendingAbort=${Boolean(this.pendingPermissionAbort)}`,
    );

    if (!this.permissionHandler) {
      this.writeControlResponse(requestId, {
        behavior: 'deny',
        message: 'No permission handler registered',
      });
      return;
    }

    const abortController = new AbortController();
    this.pendingPermissionAbort = abortController;

    this.permissionHandler(toolName, toolInput)
      .then((result) => {
        if (abortController.signal.aborted) {
          console.warn(
            `[ClaudeCodeSdkClient] permission handler resolved but aborted — dropping response: requestId=${requestId} tool=${toolName} behavior=${result.behavior}`,
          );
          return;
        }
        this.pendingPermissionAbort = null;

        console.log(
          `[ClaudeCodeSdkClient] permission handler resolved: requestId=${requestId} tool=${toolName} behavior=${result.behavior}`,
        );
        this.writeControlResponse(requestId, result);
      })
      .catch((err: Error) => {
        if (abortController.signal.aborted) {
          console.warn(
            `[ClaudeCodeSdkClient] permission handler rejected but aborted — dropping error: requestId=${requestId} tool=${toolName} error=${err.message}`,
          );
          return;
        }
        this.pendingPermissionAbort = null;
        console.error(
          `[ClaudeCodeSdkClient] permission handler rejected: requestId=${requestId} tool=${toolName} error=${err.message}`,
        );
        this.writeControlError(requestId, err.message);
      });
  }

  private handleControlCancelRequest(): void {
    console.log(
      `[ClaudeCodeSdkClient] control_cancel_request received: hasPendingAbort=${Boolean(
        this.pendingPermissionAbort,
      )}`,
    );
    this.pendingPermissionAbort?.abort();
    this.pendingPermissionAbort = null;
  }

  private writeControlResponse(requestId: string, result: ClaudeCodePermissionResult): void {
    if (!this.process?.stdin?.writable) return;

    const response = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: result,
      },
    });
    this.process.stdin.write(response + '\n');
  }

  private writeControlError(requestId: string, message: string): void {
    if (!this.process?.stdin?.writable) return;

    const response = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: requestId,
        error: message,
      },
    });
    this.process.stdin.write(response + '\n');
  }

  // -- Private: outbound control_request primitive --------------------------

  private sendControlRequest(
    subtype: string,
    requestPayload: Record<string, unknown>,
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (!this.process?.stdin?.writable) {
        console.warn(
          `[ClaudeCodeSdkClient] control_request not sent, stdin not writable: subtype=${subtype} hasProcess=${Boolean(this.process)} pid=${String(this.process?.pid)}`,
        );
        reject(
          new ControlRequestError(
            `Cannot send control_request "${subtype}": child stdin not writable`,
            subtype,
          ),
        );
        return;
      }

      const requestId = randomUUID();
      this.pendingControlRequests.set(requestId, {
        subtype,
        sentAt: Date.now(),
        resolve,
        reject,
      });

      const line = JSON.stringify({
        type: 'control_request',
        request_id: requestId,
        request: { subtype, ...requestPayload },
      });

      console.log(
        `[ClaudeCodeSdkClient] control_request sent: requestId=${requestId} subtype=${subtype} pid=${String(this.process.pid)} processUptimeMs=${this.uptimeMs()} sessionId=${this.sessionId ?? 'none'}`,
      );
      this.process.stdin.write(line + '\n');
    });
  }

  private handleControlResponse(event: ClaudeCodeSdkEvent): void {
    const response = event['response'] as
      | {
          subtype?: string | undefined;
          request_id?: string | undefined;
          response?: unknown | undefined;
          error?: string | undefined;
        }
      | undefined;
    if (!response || typeof response.request_id !== 'string') {
      console.warn('[ClaudeCodeSdkClient] control_response missing request_id — dropping');
      return;
    }

    const requestId = response.request_id;
    const pending = this.pendingControlRequests.get(requestId);
    if (!pending) {
      console.warn(
        `[ClaudeCodeSdkClient] control_response for unknown requestId=${requestId} — dropping`,
      );
      return;
    }

    this.pendingControlRequests.delete(requestId);
    const waitedMs = Date.now() - pending.sentAt;

    if (response.subtype === 'success') {
      console.log(
        `[ClaudeCodeSdkClient] control_response resolved: requestId=${requestId} subtype=${pending.subtype} waitedMs=${String(waitedMs)}`,
      );
      pending.resolve(response.response);
      return;
    }

    const message =
      typeof response.error === 'string' && response.error.length > 0
        ? response.error
        : `Control request "${pending.subtype}" failed`;
    console.error(
      `[ClaudeCodeSdkClient] control_response rejected: requestId=${requestId} subtype=${pending.subtype} waitedMs=${String(waitedMs)} error=${message}`,
    );
    pending.reject(new ControlRequestRemoteError(message, pending.subtype));
  }

  private rejectPendingControlRequests(
    makeError: (subtype: string) => Error,
    reason: string,
  ): void {
    if (this.pendingControlRequests.size === 0) return;

    const entries = Array.from(this.pendingControlRequests.entries());
    this.pendingControlRequests.clear();
    const now = Date.now();
    for (const [requestId, entry] of entries) {
      console.warn(
        `[ClaudeCodeSdkClient] control_request failed without a reply: requestId=${requestId} subtype=${entry.subtype} waitedMs=${String(now - entry.sentAt)} reason=${reason}`,
      );
      entry.reject(makeError(entry.subtype));
    }
  }

  // -- Private: pending compact wait management -----------------------------

  private resolvePendingCompactRequests(): void {
    if (this.pendingCompactRequests.length === 0) return;
    const entries = this.pendingCompactRequests.splice(0);
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
  }

  private rejectPendingCompactRequests(makeError: () => Error): void {
    if (this.pendingCompactRequests.length === 0) return;
    const entries = this.pendingCompactRequests.splice(0);
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(makeError());
    }
  }

  private removePendingCompact(entry: PendingCompactRequest): void {
    const index = this.pendingCompactRequests.indexOf(entry);
    if (index >= 0) {
      this.pendingCompactRequests.splice(index, 1);
    }
  }

  // -- Private: promise management ------------------------------------------

  private waitForResult(): Promise<ClaudeCodeTurnResult> {
    return new Promise<ClaudeCodeTurnResult>((resolve, reject) => {
      this.pendingResolve = resolve;
      this.pendingReject = reject;
    });
  }

  private resolvePending(result: ClaudeCodeTurnResult): void {
    this.activeAbortCleanup?.();
    this.activeAbortCleanup = null;
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    this.pendingReject = null;
    resolve?.(result);
  }

  private rejectPending(error: Error): void {
    this.activeAbortCleanup?.();
    this.activeAbortCleanup = null;
    const reject = this.pendingReject;
    this.pendingResolve = null;
    this.pendingReject = null;
    reject?.(error);
  }

  private setupSignalHandler(signal?: AbortSignal): void {
    if (!signal) return;

    const onAbort = () => {
      const reason = `abort signal fired, pid=${String(this.process?.pid)}`;
      console.log(
        `[ClaudeCodeSdkClient] abort signal fired: pid=${String(this.process?.pid)} uptimeMs=${this.uptimeMs()} pendingControlRequests=${this.describePendingControlRequests()} hasPendingTurn=${Boolean(this.pendingReject)}`,
      );
      this.rejectPending(new Error('Aborted'));
      this.rejectPendingControlRequests(
        (subtype) => new ControlRequestAbortedError(subtype, reason),
        reason,
      );
      this.rejectPendingCompactRequests(() => new ControlRequestAbortedError('compact', reason));
      // Rejecting the pending promise only makes the runner stop listening; the
      // spawned claude subprocess keeps running (tools, edits, bash) until it is
      // killed. Tear it down so an aborted Turn actually halts the agent.
      void this.disconnect();
    };

    signal.addEventListener('abort', onAbort);
    this.activeAbortCleanup = () => signal.removeEventListener('abort', onAbort);
  }

  // -- Private: cleanup -----------------------------------------------------

  private cleanup(): void {
    this.readline?.close();
    this.readline = null;
    this.process = null;
    this.pendingPermissionAbort?.abort();
    this.pendingPermissionAbort = null;
    const reason = 'client cleanup';
    this.rejectPendingControlRequests(
      (subtype) => new ControlRequestDisconnectedError(subtype, reason),
      reason,
    );
    this.rejectPendingCompactRequests(() => new ControlRequestDisconnectedError('compact', reason));

    if (this.launchFilesDir) {
      try {
        rmSync(this.launchFilesDir, { recursive: true, force: true });
      } catch (err: unknown) {
        // Best-effort: a leftover temp dir must not fail teardown.
        console.warn(
          `[ClaudeCodeSdkClient] launch files cleanup failed: dir=${this.launchFilesDir} error=${err instanceof Error ? err.message : String(err)}`,
        );
      }
      this.launchFilesDir = null;
    }
  }
}

// The frames that called into the client, for logging who tore it down.
function callerStack(): string {
  const frames = new Error().stack?.split('\n').slice(3, 9) ?? [];
  return frames.map((frame) => frame.trim()).join(' <- ') || 'unknown';
}

function parseControlResponse<T>(subtype: string, schema: z.ZodType<T>, raw: unknown): T {
  try {
    return schema.parse(raw);
  } catch (err) {
    if (err instanceof ZodError) {
      const summary = err.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ');
      throw new ControlRequestSchemaError(
        `${subtype} response failed schema validation: ${summary}`,
        subtype,
        err.issues,
      );
    }
    throw err;
  }
}

export function claudeTurnContent(
  prompt: string,
  attachments: readonly RunAttachmentContent[] = [],
) {
  if (attachments.length === 0) return prompt;
  return [
    { type: 'text' as const, text: prompt },
    ...attachments.flatMap((content) =>
      content.kind === 'text'
        ? [
            {
              type: 'text' as const,
              text: 'File: ' + content.fileName + '\n' + content.text,
            },
          ]
        : [
            { type: 'text' as const, text: runAttachmentImageLabel(content) },
            {
              type: 'image' as const,
              source: {
                type: 'base64' as const,
                media_type: content.mediaType,
                data: content.data,
              },
            },
          ],
    ),
  ];
}
