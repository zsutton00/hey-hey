export const SPLASH_DURATION_MS = 5170;
export const SPLASH_TIMEOUT_MS = 10_000;

interface WorkspaceAddress {
  origin: string;
  url: string;
}

/** Holds the latest workspace address until first-launch playback is done. */
export class SplashGate {
  private active = true;
  private pending: WorkspaceAddress | undefined;

  private readonly firstStart: boolean;

  constructor(firstStart: boolean) {
    this.firstStart = firstStart;
  }

  get playing(): boolean {
    return this.active;
  }

  hold(address: WorkspaceAddress): boolean {
    if (!this.active || !this.firstStart) {
      return false;
    }
    this.pending = address;
    return true;
  }

  release(): WorkspaceAddress | undefined {
    this.active = false;
    const address = this.pending;
    this.pending = undefined;
    return address;
  }
}
