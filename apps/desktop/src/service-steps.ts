// The browser-facing startup steps. The supervisor reports each one as it starts, becomes ready or
// fails, and the startup window draws one row per step. This module has no runtime imports so the
// sandboxed startup window can use it without loading the Node-only supervisor.

/** Start order. The workspace step is the single-origin UI and its ingress opening. */
export const SERVICE_STEPS = ['api', 'graph-search', 'bridge', 'workspace'] as const;
export type ServiceStep = (typeof SERVICE_STEPS)[number];

export type ServicePhase = 'waiting' | 'started' | 'ready' | 'failed';

export interface ServiceStepProgress {
  phase: ServicePhase;
  /** Epoch milliseconds when the step started; null until it does. */
  startedAt: number | null;
}

export type ServiceSteps = Record<ServiceStep, ServiceStepProgress>;

export function idleServiceSteps(): ServiceSteps {
  const idle: ServiceStepProgress = { phase: 'waiting', startedAt: null };
  return { api: idle, 'graph-search': idle, bridge: idle, workspace: idle };
}
