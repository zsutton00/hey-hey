import type { PreparedPrompt } from '@hey-hey/cli/local-supervisor';
import type { StartupView } from './startup-view.ts';

/** IPC channels between the main process and the isolated startup window. */
export const STARTUP_CHANNELS = {
  splashFinished: 'startup:splash-finished',
  splashUnavailable: 'startup:splash-unavailable',
  view: 'startup:view',
  retry: 'startup:retry',
  cleanUpAndRetry: 'startup:clean-up-and-retry',
  details: 'startup:details',
  copyPrompt: 'startup:copy-prompt',
} as const;

/** What View startup details shows: the failure plus, once offered, the troubleshooting prompt. */
export interface StartupDetails {
  view: StartupView;
  prompt: Pick<PreparedPrompt, 'text' | 'headline' | 'savedPath' | 'saveFailure'> | null;
}

/** The only API the startup window can reach. */
export interface StartupApi {
  splashFinished(): Promise<void>;
  splashUnavailable(): Promise<void>;
  onView(listener: (view: StartupView) => void): void;
  retry(): Promise<void>;
  cleanUpAndRetry(): Promise<void>;
  showDetails(): Promise<StartupDetails>;
  /** Returns what happened, for example "Copied to clipboard." or why it could not be. */
  copyPrompt(): Promise<string>;
}
