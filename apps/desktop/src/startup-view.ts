import type { NativeStartupStage } from '@hey-hey/cli/local-supervisor';
import type { StartupFailure, SupervisorState } from './native-supervisor.ts';
import {
  SERVICE_STEPS,
  type ServicePhase,
  type ServiceStep,
  type ServiceStepProgress,
} from './service-steps.ts';

/** Rows for the setup that runs before the services start. */
export type SetupStepId = 'database' | 'model';
export type StepId = SetupStepId | ServiceStep;
export type StepStatus = 'complete' | 'current' | 'waiting' | 'failed';

export interface StartupStep {
  id: StepId;
  label: string;
  status: StepStatus;
  note?: string;
  /** Epoch milliseconds when a running service step started. Set only while that step runs. */
  startedAt?: number;
}

/** Everything the isolated startup window renders. It holds no paths beyond the saved evidence. */
export interface StartupView {
  heading: string;
  stage: NativeStartupStage | null;
  steps: StartupStep[];
  /** Live download amount while the model step runs. */
  progress: string | null;
  failure: (StartupFailure & { promptOffered: boolean }) | null;
  ready: boolean;
}

const STEP_LABELS: Record<StepId, string> = {
  database: 'Initializing database',
  model: 'Downloading search model',
  api: 'Starting API',
  'graph-search': 'Starting graph search',
  bridge: 'Starting agent bridge',
  workspace: 'Opening workspace',
};
const MODEL_NOTE = 'Runs once, needs internet';

/** Setup stages name their setup row. Every service stage means all setup rows are complete. */
const STAGE_ROWS: Record<NativeStartupStage, SetupStepId | 'services'> = {
  'Locking the workspace data': 'database',
  'Cleaning up after an earlier run': 'database',
  'Validating the app bundle': 'database',
  'Preparing installation identity': 'database',
  'Initializing the database': 'database',
  'Starting PostgreSQL': 'database',
  'Starting Valkey': 'database',
  'Provisioning the application databases': 'database',
  'Migrating the workspace database': 'database',
  'Checking the search model': 'model',
  'Downloading the search model': 'model',
  'Starting the private API': 'services',
  'Starting graph and search': 'services',
  'Starting the Agent Bridge': 'services',
  'Opening the workspace': 'services',
};

const SERVICE_STATUS: Record<ServicePhase, StepStatus> = {
  waiting: 'waiting',
  started: 'current',
  ready: 'complete',
  failed: 'failed',
};

/** Formats a running step's elapsed time: seconds, then minutes and seconds. */
export function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  if (seconds < 60) {
    return `${String(seconds)}s`;
  }
  return `${String(Math.floor(seconds / 60))}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function stepStatus(index: number, currentIndex: number, failed: boolean): StepStatus {
  if (index < currentIndex) {
    return 'complete';
  }
  if (index > currentIndex) {
    return 'waiting';
  }
  return failed ? 'failed' : 'current';
}

function serviceRow(step: ServiceStep, progress: ServiceStepProgress): StartupStep {
  const status = SERVICE_STATUS[progress.phase];
  if (status === 'current' && progress.startedAt !== null) {
    return { id: step, label: STEP_LABELS[step], status, startedAt: progress.startedAt };
  }
  return { id: step, label: STEP_LABELS[step], status };
}

/**
 * Maps supervisor progress onto the First Launch rows. Setup rows follow the stage; each service
 * row follows its own reported progress. The model row appears only while the verified model is
 * missing: later launches with a verified model skip it.
 */
export function startupView(state: SupervisorState): StartupView {
  const heading = 'Setting up your workspace';
  if (state.kind === 'ready' || state.kind === 'stopping' || state.kind === 'stopped') {
    const ready = state.kind === 'ready';
    const setup: SetupStepId[] =
      ready && state.modelDownloaded ? ['database', 'model'] : ['database'];
    return {
      heading,
      stage: null,
      steps: [...setup, ...SERVICE_STEPS].map((id) => ({
        id,
        label: STEP_LABELS[id],
        status: 'complete',
      })),
      progress: null,
      failure: null,
      ready,
    };
  }

  const setup: SetupStepId[] = state.modelNeeded === true ? ['database', 'model'] : ['database'];
  const stageRow = STAGE_ROWS[state.stage];
  const currentIndex = stageRow === 'services' ? setup.length : setup.indexOf(stageRow);
  const failed = state.kind === 'failed';
  const setupRows = setup.map((id, index): StartupStep => {
    const status = stepStatus(index, currentIndex, failed);
    return id === 'model'
      ? { id, label: STEP_LABELS[id], status, note: MODEL_NOTE }
      : { id, label: STEP_LABELS[id], status };
  });
  const serviceRows = SERVICE_STEPS.map((step) => serviceRow(step, state.steps[step]));

  const detail = state.kind === 'starting' ? state.detail : null;
  const progress =
    detail === null
      ? null
      : detail.bytesTotal
        ? `${megabytes(detail.bytesDone)} of ${megabytes(detail.bytesTotal)}`
        : megabytes(detail.bytesDone);

  return {
    heading,
    stage: state.stage,
    steps: [...setupRows, ...serviceRows],
    progress,
    failure: failed
      ? {
          ...state.failure,
          // Offered once a retry has not helped and no known fix (stale-lock cleanup) applies.
          promptOffered: state.failure.attempt > 1 && !state.failure.canCleanUp,
        }
      : null,
    ready: false,
  };
}
