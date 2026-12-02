import { afterEach, expect, it, vi } from 'vitest';
import { resolveMcpEndpointUrl } from '../agents/mcp-server-config';
import { BundleInstallation } from './installation-store';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('keeps Claude tools on the private API while binding controller approval to the window', async () => {
  const api = 'http://127.0.0.1:49173';
  const web = 'http://localhost:49361';
  vi.stubEnv('HEYHEY_API_URL', api);
  vi.stubEnv('HEYHEY_WEB_ORIGIN', web);
  vi.stubEnv('HEYHEY_LOCAL_PROFILE', '/unused');
  vi.stubEnv('HEYHEY_CONTROLLER_ORIGIN', undefined);
  vi.stubEnv('HEYHEY_CONTROLLER_RP_ID', undefined);

  // Stop startup at its first disk access after the supervisor environment is applied.
  vi.spyOn(BundleInstallation.prototype, 'secrets').mockImplementation(() => new Promise(() => {}));
  expect(process.send).toBeDefined();
  await import('./desktop-bridge');

  expect(resolveMcpEndpointUrl()).toBe(api + '/mcp');
  expect(process.env['HEYHEY_CONTROLLER_ORIGIN']).toBe(web);
  expect(process.env['HEYHEY_CONTROLLER_RP_ID']).toBe('localhost');
}, 30_000);
