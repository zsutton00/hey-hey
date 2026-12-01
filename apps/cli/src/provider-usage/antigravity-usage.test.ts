import { describe, expect, it, vi } from 'vitest';
import { AntigravityNotReadyError } from '../agents/providers/antigravity/antigravity-readiness';
import { NOOP_LOGGER } from '../server/logger';
import type { ProviderModelReader } from '../server/model-catalog/provider-models';
import { RuntimeCapabilityCatalogLifecycle } from '../server/runtime-capability-catalog';
import { useTestCapabilityCatalog } from '../test-support/capability-catalog';
import { AntigravityUsagePoller } from './antigravity-usage';
import type { ProviderUsageStore } from './provider-usage-store';

const signedOut = () =>
  new AntigravityNotReadyError('not_signed_in', 'authentication failed or timed out');

describe('Antigravity quota read', () => {
  useTestCapabilityCatalog();

  it('runs only while agy has shown it is signed in, and logs why a sign-in was lost', async () => {
    let signedIn = false;
    const reader: ProviderModelReader = {
      provider: 'antigravity',
      displayName: 'Antigravity',
      readModels: () =>
        signedIn
          ? Promise.resolve({
              models: [{ id: 'gemini', label: 'Gemini', efforts: [] }],
              skipped: [],
            })
          : Promise.reject(signedOut()),
    };
    const warn = vi.spyOn(NOOP_LOGGER, 'warn');
    const catalog = new RuntimeCapabilityCatalogLifecycle(NOOP_LOGGER, [reader]);
    const readQuota = vi.fn(() =>
      signedIn
        ? Promise.resolve({ response: '', commandData: { groups: [] } })
        : Promise.reject(signedOut()),
    );
    const save = vi.fn(() => Promise.resolve());
    let now = 0;
    const poller = new AntigravityUsagePoller(
      { save } as unknown as ProviderUsageStore,
      NOOP_LOGGER,
      catalog,
      () => (now += 60_000),
      readQuota,
    );

    await poller.refresh();
    catalog.start();
    await catalog.settled();
    await poller.refresh();
    expect(readQuota).not.toHaveBeenCalled();

    signedIn = true;
    await catalog.refresh();
    await poller.refresh();
    expect(save).toHaveBeenCalledTimes(1);

    signedIn = false;
    await poller.refresh();
    await poller.refresh();
    expect(readQuota).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith('runtime_capability_catalog.provider.marked_failed', {
      provider: 'antigravity',
      reason: signedOut().message,
    });
  });
});
