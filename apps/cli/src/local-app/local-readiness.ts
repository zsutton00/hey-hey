import { setTimeout as delay } from 'node:timers/promises';

/** A service did not answer its readiness check in time. */
export class ReadinessTimeoutError extends Error {
  readonly code = 'READINESS_TIMEOUT';
  constructor(
    readonly service: string,
    timeoutMs: number,
    options?: ErrorOptions,
  ) {
    super(`${service} did not become ready within ${String(timeoutMs / 1000)} seconds.`, options);
  }
}

export interface ReadinessProbe {
  service: string;
  /** Resolves true once the service answers; a throw or false means "not yet". */
  check: () => Promise<boolean>;
  timeoutMs: number;
  intervalMs?: number;
  /** Throws to stop waiting, for example when the service's process has exited. */
  abortIf?: () => void;
}

/** Polls a readiness check until it passes, the deadline passes, or the caller aborts. */
export async function waitUntilReady(probe: ReadinessProbe): Promise<void> {
  const deadline = Date.now() + probe.timeoutMs;
  let lastFailure: unknown;
  while (Date.now() < deadline) {
    probe.abortIf?.();
    try {
      if (await probe.check()) {
        return;
      }
    } catch (error) {
      lastFailure = error;
    }
    await delay(probe.intervalMs ?? 250);
  }
  probe.abortIf?.();
  throw new ReadinessTimeoutError(
    probe.service,
    probe.timeoutMs,
    lastFailure === undefined ? undefined : { cause: lastFailure },
  );
}
