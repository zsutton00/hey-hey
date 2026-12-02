import { useEffect, useState } from "react";
import { getDeployment } from "../../services";

type DesktopBridgeAction = "connect" | "connect-in-browser" | "open-browser";

/** What the bundled app's own Agent Bridge last reported about this Mac. */
interface DesktopBridgeReport {
  connected: boolean;
  /** This Mac's machine, or null before it is first paired. */
  machineId: string | null;
}

interface DesktopBridgePresentation {
  action(action: DesktopBridgeAction): Promise<boolean>;
  /** Resolves to null until the bridge has reported for the first time. */
  connection(): Promise<DesktopBridgeReport | null>;
  onConnection(listener: (report: DesktopBridgeReport) => void): () => void;
  onFailure(listener: () => void): () => void;
}

/** "unknown" until the app's first report, so a page waits instead of offering reconnect. */
export type DesktopBridgeConnection =
  | { state: "unknown" }
  | (DesktopBridgeReport & { state: "connected" | "disconnected" });

const UNKNOWN_CONNECTION: DesktopBridgeConnection = { state: "unknown" };

const fromReport = (report: DesktopBridgeReport): DesktopBridgeConnection => ({
  ...report,
  state: report.connected ? "connected" : "disconnected",
});

/**
 * How the app sees a selected machine: "unknown" before its first report,
 * "connected" or "disconnected" when it is this Mac, and "other" for any other
 * machine or outside the app.
 */
export type SelectedMachineDesktopState =
  "unknown" | "connected" | "disconnected" | "other";

export const selectedMachineDesktopState = (
  connection: DesktopBridgeConnection | undefined,
  machineId: string | null,
): SelectedMachineDesktopState => {
  if (!connection) {
    return "other";
  }

  if (connection.state === "unknown") {
    return "unknown";
  }

  return machineId !== null && connection.machineId === machineId
    ? connection.state
    : "other";
};

declare global {
  interface Window {
    heyHeyDesktop?: DesktopBridgePresentation;
  }
}

/** The underlay is exposed only by the bundled workspace's isolated preload. */
export const getDesktopBridge = (): DesktopBridgePresentation | undefined =>
  typeof window !== "undefined" &&
  window.heyHeyDesktop &&
  getDeployment() === "local"
    ? window.heyHeyDesktop
    : undefined;

const DESKTOP_BROWSER_KEY = "heyhey:desktop-browser";

/** The system browser handoff carries presentation only, scoped to this browser tab. */
export function useDesktopBridgePresentation(): boolean {
  const native = Boolean(getDesktopBridge());
  const [browser] = useState(() => {
    if (typeof window === "undefined" || native) {
      return false;
    }

    try {
      const marked =
        new URLSearchParams(window.location.search).get("desktopBrowser") ===
          "1" || window.sessionStorage.getItem(DESKTOP_BROWSER_KEY) === "1";
      return marked && getDeployment() === "local";
    } catch (error) {
      console.error("Desktop browser presentation is unavailable", error);
      return false;
    }
  });

  useEffect(() => {
    if (browser) {
      try {
        window.sessionStorage.setItem(DESKTOP_BROWSER_KEY, "1");
      } catch (error) {
        console.error(
          "Desktop browser presentation could not be remembered",
          error,
        );
      }
    }
  }, [browser]);

  return native || browser;
}

/** undefined denotes a browser outside the bundled desktop shell. */
export function useDesktopBridgeConnection():
  DesktopBridgeConnection | undefined {
  const bridge = getDesktopBridge();
  const [connection, setConnection] =
    useState<DesktopBridgeConnection>(UNKNOWN_CONNECTION);

  useEffect(() => {
    if (!bridge) {
      return;
    }

    let current = true;
    let receivedUpdate = false;
    const unsubscribe = bridge.onConnection((report) => {
      receivedUpdate = true;
      setConnection(fromReport(report));
    });
    void bridge
      .connection()
      .then((report) => {
        if (current && !receivedUpdate && report) {
          setConnection(fromReport(report));
        }
      })
      .catch((error: unknown) =>
        console.error("Desktop Agent Bridge status unavailable", error),
      );

    return () => {
      current = false;
      unsubscribe();
    };
  }, [bridge]);

  return bridge ? connection : undefined;
}
