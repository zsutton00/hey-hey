import { useCallback, useEffect, useRef, useState } from "react";
import { Box, LinearProgress } from "@mui/material";
import { useTranslation } from "react-i18next";
import {
  getDesktopBridge,
  useDesktopBridgePresentation,
} from "./desktopBridge";
import { BRANDED_RULE_COLOR, BRANDED_TEAL } from "../BrandedFrame";
import { Local } from "./Local";

interface DesktopBridgeActionsProps {
  automatic?: boolean;
}

export function DesktopBridgeActions({
  automatic = false,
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

  const requested = useRef(false);
  const connect = useCallback(async () => {
    if (!bridge) return;
    setPending(true);
    setFailed(false);
    try {
      if (!(await bridge.action("connect"))) setFailed(true);
    } catch (error) {
      console.error("Desktop enrollment request failed", {
        name: error instanceof Error ? error.name : "UnknownError",
      });
      setFailed(true);
    } finally {
      setPending(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (automatic && bridge && !requested.current) {
      requested.current = true;
      void connect();
    }
  }, [automatic, bridge, connect]);

  useEffect(() => {
    if (!automatic || failed || !bridge) return;
    const timer = window.setTimeout(() => setFailed(true), 30000);
    return () => window.clearTimeout(timer);
  }, [automatic, failed, bridge]);

  if (!bridge) {
    return desktop ? (
      <Local>
        <p data-testid="desktop-bridge-reopen">{t("desktopBridge.reopen")}</p>
      </Local>
    ) : null;
  }

  return (
    <Local>
      <div data-testid="desktop-bridge-actions">
        {(!automatic || failed) && (
          <button disabled={pending} onClick={() => void connect()}>
            {t(
              automatic ? "localSetup.progress.retry" : "desktopBridge.connect",
            )}
          </button>
        )}
        {automatic && !failed && (
          <Box sx={{ width: "100%", my: 2 }}>
            <LinearProgress
              aria-label={t("localSetup.pairing.title")}
              sx={{
                height: 6,
                borderRadius: 3,
                bgcolor: BRANDED_RULE_COLOR,
                "& .MuiLinearProgress-bar": {
                  bgcolor: BRANDED_TEAL,
                  borderRadius: 3,
                },
              }}
            />
          </Box>
        )}
        {failed && <p role="alert">{t("desktopBridge.actionFailed")}</p>}
      </div>
    </Local>
  );
}
