/** The one failure every provider reports when its sandbox cannot start. Nothing runs without it. */
export class SandboxUnavailableError extends Error {
  public readonly code = 'SANDBOX_UNAVAILABLE';

  public constructor(reason: string, cause?: unknown) {
    super(`The sandbox could not start, so nothing was run: ${reason}`, { cause });
    this.name = 'SandboxUnavailableError';
  }
}

/** The sandbox program's own complaint, when it refused to start the command it was given. */
export const sandboxStartFailure = (stderr: string): string | null =>
  /^(?:sandbox-exec|bwrap): .+$/mu.exec(stderr)?.[0] ?? null;
