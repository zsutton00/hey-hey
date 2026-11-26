import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getDesktopBridge,
  useDesktopBridgePresentation,
} from "./desktopBridge";
import { Local } from "./Local";

interface DesktopBridgeActionsProps {
  browserOnly?: boolean;
  showBrowser?: boolean;
}

export function DesktopBridgeActions({
  browserOnly = false,
  showBrowser = false,
}: DesktopBridgeActionsProps) {
  const { t } = useTranslation();
  const bridge = getDesktopBridge();
  const desktop = useDesktopBridgePresentation();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(
    () =>
      bridge?.onFailure(() => {
        setPending(false);
        setFailed(true);
      }),
    [bridge],
  );

  if (!bridge) {
    return desktop && !browserOnly ? (
      <Local>
        <p data-testid="desktop-bridge-reopen">{t("desktopBridge.reopen")}</p>
      </Local>
    ) : null;
  }

  const handleAction = async (action: Parameters<typeof bridge.action>[0]) => {
    setPending(true);
    setFailed(false);
    try {
      setFailed(!(await bridge.action(action)));
    } catch (error) {
      console.error("Desktop Agent Bridge action failed", error);
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <Local>
      <div data-testid="desktop-bridge-actions">
        {!browserOnly && (
          <button
            disabled={pending}
            onClick={() => void handleAction("connect")}
          >
            {t("desktopBridge.connect")}
          </button>
        )}
        {(showBrowser || browserOnly) && (
          <button
            disabled={pending}
            onClick={() =>
              void handleAction(
                browserOnly ? "open-browser" : "connect-in-browser",
              )
            }
          >
            {t("desktopBridge.openBrowser")}
          </button>
        )}
        {failed && <p role="alert">{t("desktopBridge.actionFailed")}</p>}
      </div>
    </Local>
  );
}
