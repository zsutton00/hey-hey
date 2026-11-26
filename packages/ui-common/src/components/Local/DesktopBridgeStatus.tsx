import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DesktopBridgeActions } from "./DesktopBridgeActions";
import {
  useDesktopBridgeConnection,
  useDesktopBridgePresentation,
} from "./desktopBridge";
import { useThisMacBrowserConnection } from "./useThisMacBrowserConnection";

interface DesktopBridgeStatusProps {
  /** Shown once this Mac's bridge is connected. */
  connected: ReactNode;
}

/**
 * This Mac's Agent Bridge: waiting, connected, or recovery actions. The app
 * window uses the app's live report; a browser tab uses this Mac's own machine,
 * never another paired machine's presence.
 */
export function DesktopBridgeStatus({ connected }: DesktopBridgeStatusProps) {
  const { t } = useTranslation();
  const connection = useDesktopBridgeConnection();
  const desktop = useDesktopBridgePresentation();
  const browserConnection = useThisMacBrowserConnection(desktop && !connection);

  const state = connection ? connection.state : browserConnection;

  if (state === "unknown" || state === "checking") {
    return (
      <p data-testid="desktop-bridge-waiting">
        {t("desktopBridge.connecting")}
      </p>
    );
  }

  if (state === "connected") {
    return connected;
  }

  return (
    <>
      {state === "unavailable" && (
        <p data-testid="desktop-bridge-status-unavailable">
          {t("desktopBridge.statusUnavailable")}
        </p>
      )}
      <DesktopBridgeActions showBrowser />
    </>
  );
}
