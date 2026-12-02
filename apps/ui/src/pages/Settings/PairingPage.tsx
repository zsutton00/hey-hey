import {
  DesktopBridgeStatus,
  useDesktopBridgePresentation,
} from "@hey-hey/ui-common/components";
import { useTranslation } from "react-i18next";
import { Box, Typography } from "@mui/material";
import {
  DetailPageContainer,
  DetailPageHeader,
  PageBreadcrumbs,
} from "../../components/Layout";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ClaimMachine, type PairingJourney } from "./ClaimMachine";

interface PairingPageProps {
  journey?: PairingJourney;
}

/**
 * An in-app path to return to after pairing (for example the conversation the
 * person was continuing). Only same-origin absolute paths are accepted.
 */
export const readInternalReturnPath = (value: string | null): string | null => {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\") || value.startsWith("/pairing")) return null;
  return value;
};

export const PairingPage = ({
  journey = "first-machine",
}: PairingPageProps) => {
  const { t } = useTranslation();
  const desktop = useDesktopBridgePresentation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const localSetupReturn =
    journey === "first-machine" && searchParams.get("returnTo") === "local";
  const internalReturn = localSetupReturn
    ? null
    : readInternalReturnPath(searchParams.get("returnTo"));
  const authorizationTarget =
    journey === "first-machine" &&
    searchParams.get("intent") === "authorize-browser" &&
    searchParams.get("machineId") &&
    searchParams.get("machineName")
      ? {
          machineId: searchParams.get("machineId")!,
          machineName: searchParams.get("machineName")!,
        }
      : undefined;

  return (
    <Box data-testid="pairing-page">
      <PageBreadcrumbs items={[{ label: "Pairing", isCurrent: true }]} />
      <DetailPageContainer maxWidth="md">
        <DetailPageHeader
          title={
            <Typography component="h1" variant="h4">
              {authorizationTarget
                ? `Authorize this browser for ${authorizationTarget.machineName}`
                : journey === "existing-machine"
                  ? "Add a controller"
                  : "Pair an Agent Bridge"}
            </Typography>
          }
        />
        <Box sx={{ px: 1.5, pb: 3 }}>
          {desktop &&
          !authorizationTarget &&
          journey === "first-machine" &&
          !searchParams.has("code") ? (
            <DesktopBridgeStatus
              connected={
                <Typography>{t("onboarding.local.connected")}</Typography>
              }
            />
          ) : (
            <ClaimMachine
              initialCode={localSetupReturn ? null : searchParams.get("code")}
              journey={journey}
              authorizationTarget={authorizationTarget}
              completionActionLabel={
                localSetupReturn
                  ? "Continue to Hey Hey"
                  : internalReturn
                    ? "Return to conversation"
                    : "Go to projects"
              }
              onCompletionAction={() =>
                navigate(
                  localSetupReturn ? "/local" : (internalReturn ?? "/projects"),
                )
              }
            />
          )}
        </Box>
      </DetailPageContainer>
    </Box>
  );
};
