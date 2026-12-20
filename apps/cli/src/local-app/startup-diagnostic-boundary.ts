import { MachineEnrollmentClaimFailureCode } from '@hey-hey/contracts/api';
import { DockerProcessError, type DockerFailureRecord } from './docker-process';
import { z } from 'zod';

const safeCode = z.enum([
  'ENOENT',
  'EACCES',
  'EPERM',
  'ENOSPC',
  'EBUSY',
  'EPIPE',
  'EDQUOT',
  'EIO',
  'EFBIG',
  'EROFS',
  'EMFILE',
  'ENFILE',
  'EEXIST',
  'ENOTDIR',
  'ELOOP',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ABORT_ERR',
  'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
  'PLATFORM_UNAVAILABLE',
  'PERMISSION_DENIED',
  'DEFAULT_COLLECTION_MISSING',
  'STORAGE_LOCKED',
  'STORAGE_FAILURE',
  'CORRUPTED_DATA',
  'SERIALIZATION_ERROR',
  'DOCKER_EXIT',
  'DOCKER_TIMEOUT',
  'DOCKER_UNAVAILABLE',
  'READINESS_TIMEOUT',
  'RELEASE_MISMATCH',
  'INSTALLATION_IDENTITY_MISSING',
  'INVALID_MACHINE_MATERIAL',
  'RATE_LIMITED',
  'NETWORK_ERROR',
  'INVALID_RESPONSE',
  'UNEXPECTED',
  'INVALID_JSON',
  'VALIDATION_FAILED',
  'MACHINE_ENROLLMENT_INVALID_TRANSITION',
  'MACHINE_ENROLLMENT_AUTHENTICATION_FAILED',
  'UNAUTHORIZED',
  'ERR_NETWORK',
  'ERR_BAD_REQUEST',
  'ERR_BAD_RESPONSE',
  // Desktop app: lifecycle lock, native processes, bundle and model validation, SQL migrations.
  'ENOEXEC',
  'EADDRINUSE',
  'EBADARCH',
  'STALE_LIFECYCLE_LOCK',
  'PORT_IN_USE',
  'CHILD_EXITED',
  'CHILD_START_FAILED',
  'CHILD_OWNERSHIP_UNVERIFIED',
  'CHILD_STOP_UNCONFIRMED',
  'CHILD_CONTAINMENT_UNAVAILABLE',
  'PROFILE_RELEASE_NEWER',
  'INITDB_FAILED',
  'PROVISIONING_FAILED',
  'POSTGRES_START_FAILED',
  'POSTGRES_STATUS_FAILED',
  'MISSING_ARTIFACT',
  'WRONG_ARCHITECTURE',
  'ARTIFACT_MISMATCH',
  'ARTIFACT_NOT_EXECUTABLE',
  'INVALID_ARTIFACT',
  'UNDECLARED_ARTIFACT',
  'INVALID_MANIFEST',
  'RUNTIME_PIN_MISMATCH',
  'RUNTIME_RELEASE_MISMATCH',
  'WORKER_RELEASE_MISMATCH',
  'MODEL_MISMATCH',
  'DESKTOP_MIGRATION_FAILED',
  'UNSUPPORTED_MIGRATION',
  'DUPLICATE_MIGRATION',
  'MISSING_BASELINE',
  'INVALID_MIGRATION_HISTORY',
  'MIGRATION_CHECKSUM_MISMATCH',
  'MIGRATION_HISTORY_MISSING',
  'MIGRATION_OPTIONS_MISSING',
  'UPDATE_UNAVAILABLE',
  'UPDATE_METADATA_INVALID',
  'UPDATE_PLATFORM_MISMATCH',
  'UPDATE_LOCATION_UNTRUSTED',
  'UPDATE_SIZE_MISMATCH',
  'UPDATE_DIGEST_MISMATCH',
  'UPDATE_PUBLISHER_UNTRUSTED',
  'UPDATE_PUBLISHER_UNVERIFIED',
  'UPDATE_INSTALLER_NOT_STARTED',
  'UPDATE_APPROVAL_DECLINED',
  'UPDATE_APPROVAL_TIMEOUT',
  'UPDATE_NATIVE_FAILED',
  ...Object.values(MachineEnrollmentClaimFailureCode),
]);
/** The closed vocabulary of cause codes; also used to recognise codes in unstructured output. */
export const startupErrorCodes: readonly string[] = safeCode.options;
const errorBoundary = z.object({
  code: safeCode.optional().catch(undefined),
  osStatus: z.number().int().optional().catch(undefined),
  nativeError: z
    .object({
      domain: z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/u)
        .optional()
        .catch(undefined),
      code: z.number().int(),
    })
    .optional()
    .catch(undefined),
  writeAccessProbe: z
    .object({
      location: z.enum(['app', 'folder']),
      fsCode: z.string().regex(/^E[A-Z0-9]{1,20}$|^UNKNOWN$/u),
    })
    .optional()
    .catch(undefined),
  status: z.number().int().min(100).max(599).optional().catch(undefined),
  statusCode: z.number().int().min(100).max(599).optional().catch(undefined),
  response: z
    .object({
      status: z.number().int().min(100).max(599),
      data: z
        .object({ code: safeCode.optional(), errorCode: safeCode.optional() })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
  exitCode: z.number().int().nullable().optional().catch(undefined),
  signal: z.enum(['SIGTERM', 'SIGKILL', 'SIGINT']).nullable().optional().catch(undefined),
  cause: z.unknown().optional(),
});

export interface SafeStartupCause {
  code: string;
  osStatus?: number;
  /** The macOS error an updater reported: its domain and number, never its message. */
  nativeError?: { domain?: string | undefined; code: number };
  /** Which install location failed the write check before an update, and its filesystem code. */
  writeAccessProbe?: { location: 'app' | 'folder'; fsCode: string };
  status?: number;
  exitCode?: number | null;
  signal?: string | null;
  cause?: SafeStartupCause;
  docker?: DockerFailureRecord;
}

/** Error messages, stacks and process output are untrusted content, never diagnostic fields. */
export function safeStartupCause(error: unknown, depth = 0): SafeStartupCause {
  if (error instanceof DockerProcessError) {
    return {
      code: error.code,
      exitCode: error.diagnostic.exitCode,
      signal: error.diagnostic.signal,
      docker: error.diagnostic,
    };
  }
  const processExit = z
    .object({
      code: z.number().int(),
      signal: z.enum(['SIGTERM', 'SIGKILL', 'SIGINT']).nullable().optional(),
    })
    .safeParse(error);
  if (processExit.success) {
    return {
      code: 'PROCESS_EXIT',
      exitCode: processExit.data.code,
      ...(processExit.data.signal !== undefined ? { signal: processExit.data.signal } : {}),
    };
  }
  const parsed = errorBoundary.safeParse(error);
  if (!parsed.success) {
    return { code: 'UNCLASSIFIED_FAILURE' };
  }
  const { code, exitCode, signal, cause } = parsed.data;
  const status = parsed.data.status ?? parsed.data.statusCode ?? parsed.data.response?.status;
  return {
    ...(parsed.data.osStatus !== undefined ? { osStatus: parsed.data.osStatus } : {}),
    ...(parsed.data.nativeError ? { nativeError: parsed.data.nativeError } : {}),
    ...(parsed.data.writeAccessProbe ? { writeAccessProbe: parsed.data.writeAccessProbe } : {}),
    code:
      parsed.data.response?.data?.code ??
      parsed.data.response?.data?.errorCode ??
      code ??
      (status
        ? 'HTTP_FAILURE'
        : error instanceof SyntaxError
          ? 'INVALID_JSON'
          : error instanceof Error && error.name === 'ZodError'
            ? 'VALIDATION_FAILED'
            : 'UNCLASSIFIED_FAILURE'),
    ...(status !== undefined ? { status } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(cause !== undefined
      ? {
          cause: depth < 4 ? safeStartupCause(cause, depth + 1) : { code: 'CAUSE_CHAIN_TRUNCATED' },
        }
      : {}),
  };
}

/** The desktop app's native startup stages, in the order its supervisor runs them. */
export const nativeStartupStages = [
  'Locking the workspace data',
  'Cleaning up after an earlier run',
  'Validating the app bundle',
  'Preparing installation identity',
  'Initializing the database',
  'Starting PostgreSQL',
  'Starting Valkey',
  'Provisioning the application databases',
  'Migrating the workspace database',
  'Checking the search model',
  'Downloading the search model',
  'Starting the private API',
  'Starting graph and search',
  'Starting the Agent Bridge',
  'Opening the workspace',
] as const;
export type NativeStartupStage = (typeof nativeStartupStages)[number];

export const startupStages = [
  'Checking local installation',
  'Checking graph/search model files',
  'Updating the web app address and bridge port',
  'Checking application readiness',
  'Preparing protected local storage',
  'Stopping application for the matching release update',
  'Downloading matching application images',
  'Starting PostgreSQL and Redis',
  'Provisioning separate application databases',
  'Migrating the application database',
  'Starting application services',
  ...nativeStartupStages,
] as const;

const applicationState = z.enum([
  'update',
  'update-restart',
  'installation',
  'prerequisite',
  'progress',
  'recovery',
  'ready',
  'stop',
  'stopped',
  'exited',
  'cancelled',
  'docker-repair',
  'troubleshooting',
]);
const service = z.enum(['api', 'ui', 'postgres', 'redis', 'graph-search', 'api,ui']);
const nativeService = z.enum(['postgres', 'valkey', 'api', 'graph-search', 'bridge', 'ui']);
const schemas: Record<string, z.ZodType<Record<string, unknown>>> = {
  'local.application.state': z.object({
    state: applicationState,
    action: z.enum(startupStages).optional().catch(undefined),
  }),
  'local.application.failure': z.object({
    operation: z.enum(['startup', 'stop', 'update', 'inspect']),
    action: z.enum(startupStages).optional().catch(undefined),
    error: z.unknown(),
  }),
  'local.docker.pull_summary': z.object({
    outcome: z.enum(['finished', 'failed']),
    mode: z.enum(['json', 'text']),
    layersDone: z.number().int().nonnegative(),
    layersTotal: z.number().int().nonnegative(),
    bytesDone: z.number().nonnegative(),
    bytesTotal: z.number().nonnegative().nullable(),
    unrecognizedLines: z.number().int().nonnegative(),
    elapsedMs: z.number().nonnegative(),
  }),
  'local.docker.inspection_failed': z.object({ error: z.unknown() }),
  'local.docker.repair_failed': z.object({ error: z.unknown() }),
  'local.docker.repair_decision': z.object({
    decision: z.enum(['accepted', 'declined', 'applied']),
  }),
  'local.docker.prerequisite': z.object({ reasonCode: z.enum(['missing', 'stopped', 'compose']) }),
  'local.docker.command': z.object({
    operation: z.enum(['--version', 'info', 'compose', 'ps', 'inspect', 'volume']),
  }),
  'local.docker.command_failed': z.object({
    operation: z.enum(['--version', 'info', 'compose', 'ps', 'inspect', 'volume']),
    error: z.unknown(),
  }),
  'local.docker.service_start_failed': z.object({ service, error: z.unknown() }),
  'local.docker.service_restart_failed': z.object({ service, error: z.unknown() }),
  'local.docker.readiness.waiting': z.object({
    attempt: z.number().int().nonnegative(),
    observations: z
      .array(
        z.object({
          service,
          present: z.boolean(),
          running: z.boolean(),
          status: z
            .enum([
              'created',
              'running',
              'paused',
              'restarting',
              'removing',
              'exited',
              'dead',
              'absent',
              'unknown',
            ])
            .catch('unknown'),
          health: z.enum(['starting', 'healthy', 'unhealthy', 'unknown']).catch('unknown'),
        }),
      )
      .max(5),
  }),
  'local.docker.signing_keys_unavailable': z.object({
    status: z.number().int().min(100).max(599).optional(),
    error: z.unknown().optional(),
  }),
  'local.credential.operation_failed': z.object({
    operation: z.enum(['store', 'retrieve', 'delete']),
    error: z.unknown(),
  }),
  'local.pairing.failure': z.object({ error: z.unknown() }),
  'local.protected_storage': z.object({
    outcome: z.enum(['checking', 'ready', 'failed']),
    error: z.unknown().optional(),
  }),
  'local.pairing.step': z.object({
    state: z.enum([
      'browser-handoff',
      'waiting-for-browser',
      'local-review',
      'activating',
      'problem',
      'finished',
    ]),
    outcome: z
      .enum(['confirmed', 'declined', 'expired', 'terminal', 'cancelled', 'failed'])
      .optional(),
  }),
  'local.pairing.readiness': z.object({
    state: z
      .enum([
        'ready',
        'unpaired',
        'machine-unrecognized',
        'legacy-controller-enrollment-required',
        'enrollment-pending',
        'no-controller',
        'machine-revoked',
        'locally-inconsistent',
      ])
      .catch('locally-inconsistent'),
  }),
  'local.browser.open': z.object({
    outcome: z.enum(['requested', 'opened', 'failed']),
    error: z.unknown().optional(),
  }),
  'local.repair': z.object({
    state: z.enum(['requested', 'approved', 'declined', 'completed', 'dismissed', 'failed']),
    error: z.unknown().optional(),
  }),
  'local.model.present': z.object({ file: z.enum(['model_quantized.onnx', 'tokenizer.json']) }),
  'local.model.download_started': z.object({
    file: z.enum(['model_quantized.onnx', 'tokenizer.json']),
  }),
  'local.model.download_finished': z.object({
    file: z.enum(['model_quantized.onnx', 'tokenizer.json']),
    bytes: z.number().nonnegative(),
  }),
  'local.model.download_failed': z.object({
    file: z.enum(['model_quantized.onnx', 'tokenizer.json']),
    error: z.unknown(),
  }),
  'local.installation.secrets_unreadable': z.object({ error: z.unknown() }),
  'local.release.selected': z.object({
    cliVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u),
  }),
  'local.release_source.manifest_unreadable': z.object({ error: z.unknown() }),
  'local.release.optional_check_unavailable': z.object({ error: z.unknown() }),
  'local.release.update_work_unavailable': z.object({ error: z.unknown() }),
  'local.lifecycle.stale_lock_reclaimed': z.object({}),
  'local.native.child_started': z.object({ service: nativeService }),
  'local.native.child_exited': z.object({
    service: nativeService,
    exitCode: z.number().int().nullable(),
    signal: z
      .string()
      .regex(/^SIG[A-Z0-9]{1,10}$/u)
      .nullable(),
    expected: z.boolean(),
  }),
  'local.native.child_stopped': z.object({
    service: nativeService,
    outcome: z.enum(['stopped', 'escalated', 'not_running']),
  }),
  'local.native.leftover_stopped': z.object({
    service: nativeService,
    outcome: z.enum(['stopped', 'escalated', 'not_running']),
  }),
  'local.native.readiness_timeout': z.object({ service: nativeService }),
  // Windows child containment: the failed step and its Windows error code, never helper output.
  'local.native.containment': z.object({
    outcome: z.enum(['contained', 'failed']),
    attempt: z.number().int().min(1).max(2),
    step: z
      .enum([
        'CREATE_JOB',
        'SET_LIMITS',
        'OPEN_APP',
        'SHARE_JOB',
        'ASSIGN_APP',
        'POWERSHELL',
        'LAUNCH',
        'TIMEOUT',
        'UNREADABLE',
      ])
      .optional(),
    windowsError: z.number().int().optional(),
    error: z.unknown().optional(),
  }),
  'local.native.ready': z.object({
    webPort: z.number().int().min(1).max(65535),
    modelDownloaded: z.boolean(),
  }),
  'local.native.quit': z.object({
    reason: z.enum(['quit', 'update']),
    outcome: z.enum([
      'cancelled',
      'interrupted',
      'stopped',
      'inspection_failed',
      'rechecked',
      'stop_unconfirmed',
      'owner_stop_failed',
    ]),
    activeCount: z.number().int().nonnegative().optional(),
    // stop_unconfirmed: the service still stopping when the shutdown budget ran out.
    service: nativeService.optional(),
    deadlineMs: z.number().int().positive().optional(),
    error: z.unknown().optional(),
  }),
};

export function selectStartupFields(
  event: string,
  fields: unknown,
): Record<string, unknown> | null {
  const schema = schemas[event];
  if (!schema) {
    return null;
  }
  const parsed = schema.safeParse(fields);
  if (!parsed.success) {
    return null;
  }
  const selected = { ...parsed.data };
  if ('error' in selected) {
    selected['error'] = safeStartupCause(selected['error']);
  }
  return selected;
}
