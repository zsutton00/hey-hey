/**
 * The backend-neutral core shared by `heyhey local` (Docker Compose) and the desktop app (native
 * processes): installation identity, the lifecycle lock and its owners, readiness probing, saved
 * startup diagnostics, the troubleshooting prompt, the model download and the API configuration.
 * Docker inspection, Compose and Colima recovery stay in the Docker backend and are not exported.
 */
export { version as cliVersion } from '../../package.json';
export {
  BundleInstallation,
  InstallationIdentity,
  type InstallationRecord,
  type InstallationSecrets,
} from './installation-store';
export {
  LifecycleLockedError,
  LocalBridgeLifecycle,
  LocalLifecycleOwners,
  StaleLifecycleLockError,
  type DisclosedOwner,
} from './lifecycle-owners';
export { ReadinessTimeoutError, waitUntilReady, type ReadinessProbe } from './local-readiness';
export { StartupDiagnostics, type StartupEvidenceCollector } from './startup-diagnostics';
export {
  TroubleshootingPrompt,
  type PreparedPrompt,
  type PromptReopening,
} from './troubleshooting-prompt-owner';
export type { TroubleshootingChannel } from './troubleshooting-prompt';
export type { ClipboardResult, ClipboardWriter } from './clipboard';
export { ModelDownloader, type ModelFile } from './model-downloader';
export type { DownloadDetail } from './pull-progress';
export {
  LOCAL_AGENT_PORT_VARIABLE,
  localApiEnvironment,
  localWebOrigin,
  localWebSocketUrl,
  provisioningSql,
  type InfrastructureEndpoints,
} from './local-environment';
export {
  nativeStartupStages,
  safeStartupCause,
  type NativeStartupStage,
  type SafeStartupCause,
} from './startup-diagnostic-boundary';
export { SERVICE_LOG_TAIL_LINES, summarizeServiceLog } from './service-log-summary';
export { observeServerLogs, StructuredServerLogger, type ServerLogEntry } from '../server/logger';

export { createLocalHandoff } from './local-browser-handoff';
