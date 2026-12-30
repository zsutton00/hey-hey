export type SandboxedProvider = 'claude' | 'codex' | 'opencode' | 'antigravity';

/**
 * The systems on which each provider uses the shared sandbox; elsewhere it keeps its previous one.
 * macOS was switched on for testing in development, before `scripts/claude-sandbox-check` had
 * passed there. When every pair is listed, delete this file and the old paths.
 */
const MOVED: Readonly<Record<SandboxedProvider, readonly NodeJS.Platform[]>> = {
  claude: ['darwin'],
  codex: ['darwin'],
  opencode: ['darwin'],
  antigravity: ['darwin'],
};

export const usesSharedSandbox = (provider: SandboxedProvider): boolean =>
  MOVED[provider].includes(process.platform);
