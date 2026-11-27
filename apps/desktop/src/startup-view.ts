import type { NativeStartupStage } from '@hey-hey/cli/local-supervisor';
import type { StartupFailure, SupervisorState } from './native-supervisor.ts';

export type StepId = 'database' | 'model' | 'workspace';
export type StepStatus = 'complete' | 'current' | 'waiting' | 'failed';

export interface StartupStep {
  id: StepId;
  label: string;
  status: StepStatus;
  note?: string;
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
  workspace: 'Starting workspace',
};
const MODEL_NOTE = 'Runs once, needs internet';

const STAGE_STEPS: Record<NativeStartupStage, StepId> = {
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
  'Starting the private API': 'workspace',
  'Starting graph and search': 'workspace',
  'Starting the Agent Bridge': 'workspace',
  'Opening the workspace': 'workspace',
};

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

/**
 * Maps supervisor progress onto the First Launch steps. The model step appears only while the
 * verified model is missing: later launches with a verified model show two steps.
 */
export function startupView(state: SupervisorState): StartupView {
  const heading = 'Setting up your workspace';
  if (state.kind === 'ready' || state.kind === 'stopping' || state.kind === 'stopped') {
    const ready = state.kind === 'ready';
    const ids: StepId[] =
      ready && state.modelDownloaded
        ? ['database', 'model', 'workspace']
        : ['database', 'workspace'];
    return {
      heading,
      stage: null,
      steps: ids.map((id) => ({ id, label: STEP_LABELS[id], status: 'complete' })),
      progress: null,
      failure: null,
      ready,
    };
  }

  const ids: StepId[] =
    state.modelNeeded === true ? ['database', 'model', 'workspace'] : ['database', 'workspace'];
  const currentIndex = ids.indexOf(STAGE_STEPS[state.stage]);
  const failed = state.kind === 'failed';
  const steps = ids.map((id, index): StartupStep => {
    const status = stepStatus(index, currentIndex, failed);
    return id === 'model'
      ? { id, label: STEP_LABELS[id], status, note: MODEL_NOTE }
      : { id, label: STEP_LABELS[id], status };
  });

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
    steps,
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
