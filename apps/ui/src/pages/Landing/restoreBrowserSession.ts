import { initializeBrowserApiRuntime } from "@hey-hey/ui-common/clients";
import {
  browserApiAuthAdapter,
  refreshAuthToken,
} from "@hey-hey/ui-common/services";

/**
 * Resolves when this browser has a signed-in session and rejects otherwise.
 * It renews through the application's own authentication service, which
 * coordinates the rotating session cookie across tabs.
 */
export async function restoreBrowserSession(): Promise<void> {
  initializeBrowserApiRuntime({ authAdapter: browserApiAuthAdapter });
  await refreshAuthToken();
}
