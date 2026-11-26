import { useEffect, useState } from "react";
import { useUserPairedMachines } from "../../data";
import {
  createDirectoryBindingApi,
  resolveLocalDirectoryRuntimeBaseUrl,
} from "../AgentSession/runtime/directoryBindingApi";

/**
 * This Mac's connection as a browser tab outside the app window can tell it.
 * "unavailable" means the tab could not identify this Mac, so it must not
 * claim a connection on another machine's behalf.
 */
export type ThisMacBrowserConnection =
  "checking" | "connected" | "disconnected" | "unavailable";

/**
 * Identifies this Mac through its own Agent Bridge over loopback, then reads
 * that machine's live presence. Another paired machine being online never
 * counts. Disabled inside the app window, where the app reports directly.
 */
export function useThisMacBrowserConnection(
  enabled: boolean,
): ThisMacBrowserConnection {
  const [thisMac, setThisMac] = useState<
    | { state: "checking" }
    | { state: "unavailable" }
    | { state: "known"; machineId: string }
  >({ state: "checking" });
  const { machines, isLoading } = useUserPairedMachines({ enabled });

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let cancelled = false;
    createDirectoryBindingApi(resolveLocalDirectoryRuntimeBaseUrl())
      .listRepos()
      .then(
        ({ machineId }) => {
          if (!cancelled) {
            setThisMac({ state: "known", machineId });
          }
        },
        (error: unknown) => {
          console.error("This Mac's Agent Bridge could not be reached", error);
          if (!cancelled) {
            setThisMac({ state: "unavailable" });
          }
        },
      );

    return () => {
      cancelled = true;
    };
  }, [enabled]);

  if (thisMac.state !== "known") {
    return thisMac.state;
  }

  if (isLoading) {
    return "checking";
  }

  const machine = machines.find(
    (candidate) => candidate.machineId === thisMac.machineId,
  );
  if (!machine || machine.revokedAt) {
    return "unavailable";
  }

  return machine.active ? "connected" : "disconnected";
}
