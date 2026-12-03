import { afterEach, describe, expect, it, vi } from 'vitest';
import { EncryptedCredentialFileStore } from '../credentials/fallback';
import { resolveBaseDir, resolveProfileDataDir, setApplicationDataDirectory } from './paths';

describe('application data directory', () => {
  afterEach(() => {
    setApplicationDataDirectory(null);
    vi.unstubAllEnvs();
  });

  it('keeps every default store in the application folder across local API ports', () => {
    vi.stubEnv('HEYHEY_SESSION_DIR', '');
    vi.stubEnv('HEYHEY_PROFILE', 'work');
    setApplicationDataDirectory('/app/cli');

    for (const port of ['50001', '50002']) {
      vi.stubEnv('HEYHEY_API_URL', `http://127.0.0.1:${port}`);
      expect(resolveBaseDir()).toBe('/app/cli');
      expect(resolveProfileDataDir()).toBe('/app/cli');
    }
    expect(new EncryptedCredentialFileStore()).toHaveProperty('directory', '/app/cli');
  });
});
