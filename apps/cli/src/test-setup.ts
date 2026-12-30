/**
 * Keep global test setup side-effect free. Individual suites construct their
 * own concrete owners so Vitest can replace process and network boundaries
 * before the modules under test are loaded.
 */
import { vi } from 'vitest';

// The shared sandbox starts a real system sandbox and refuses fixtures in the temp folder, which it
// leaves writable. Suites cover its rules directly; scripts/claude-sandbox-check runs it for real.
vi.mock('./agents/sandbox/rollout', () => ({ usesSharedSandbox: () => false }));
