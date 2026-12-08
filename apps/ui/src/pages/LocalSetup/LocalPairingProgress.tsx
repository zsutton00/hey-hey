import { Box } from "@mui/material";
import { useTranslation } from "react-i18next";
import type { LocalSetupStatusDto } from "@hey-hey/ui-common/api";
import {
  DesktopBridgeActions,
  ThinkingText,
} from "@hey-hey/ui-common/components";

interface LocalPairingProgressProps {
  /** Shown only when connecting fails; progress itself has no controls. */
  failed: boolean;
  pairingState: LocalSetupStatusDto["pairingState"];
  onRetry: () => void;
  /** The terminal, not the passkey alone, finishes this pairing. */
  confirmAtTerminal?: boolean;
  desktop?: boolean;
}

/** Button-free handoff after the passkey: it moves on by itself once the connection is real. */
export function LocalPairingProgress({
  failed,
  pairingState,
  onRetry,
  confirmAtTerminal = false,
  desktop = false,
}: LocalPairingProgressProps): React.JSX.Element {
  const { t } = useTranslation();

  const unavailable =
    pairingState === "REJECTED" ||
    pairingState === "EXPIRED" ||
    pairingState === "UNAVAILABLE";
  const failureKey =
    pairingState === "REJECTED"
      ? "localSetup.progress.rejected"
      : pairingState === "EXPIRED"
        ? "localSetup.progress.expired"
        : pairingState === "UNAVAILABLE"
          ? "localSetup.progress.unavailable"
          : "localSetup.progress.failed";

  return (
    <Box
      data-testid="local-pairing-progress"
      aria-live="polite"
      sx={{ textAlign: "center" }}
    >
      {!unavailable && !failed && (
        <p>
          {t(
            desktop && !confirmAtTerminal
              ? "localSetup.progress.explanationDesktop"
              : "localSetup.progress.explanation",
          )}
        </p>
      )}
      {!unavailable &&
        !failed &&
        (confirmAtTerminal ? (
          <p role="status" data-testid="local-pairing-confirm-in-terminal">
            {t(
              desktop
                ? "desktopBridge.confirm"
                : "localSetup.progress.confirmInTerminal",
            )}
          </p>
        ) : desktop ? null : (
          <p data-testid="local-pairing-terminal-hint">
            {t("localSetup.progress.terminalHint")}
          </p>
        ))}
      {failed || unavailable ? (
        <>
          <p role="alert" data-testid="local-pairing-progress-error">
            {t(desktop ? "desktopBridge.connectionFailed" : failureKey)}
          </p>
          {desktop && <DesktopBridgeActions />}
          {!unavailable && (
            <button
              data-testid="local-pairing-progress-retry"
              onClick={onRetry}
            >
              {t("localSetup.progress.retry")}
            </button>
          )}
        </>
      ) : (
        <ThinkingText text="" sx={{ marginTop: 2 }} />
      )}
    </Box>
  );
}
