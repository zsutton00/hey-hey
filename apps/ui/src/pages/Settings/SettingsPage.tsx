import { useAuth } from "@hey-hey/ui-common/context";
import { KEYS } from "@hey-hey/ui-common/i18n";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import { Box, Button, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  DetailPageContainer,
  DetailPageHeader,
  PageBreadcrumbs,
} from "../../components/Layout";
import { PasswordSection } from "./PasswordSection";
import { ConversationsSection } from "./ConversationsSection";
import { SettingsMenu, type SettingsItem } from "./SettingsMenu";
import { ClaimMachine } from "./ClaimMachine";
import { MachinesList } from "./MachinesList";
import { AccountPasskeysSection } from "./AccountPasskeysSection";

/** Breadcrumb labels; a key is translated where it is shown. */
const ITEMS: Record<SettingsItem, string> = {
  password: "Password",
  passkeys: "Passkeys",
  conversations: "transcriptSharing.menuItem",
  "agent-bridges": "Agent Bridges",
};

type SettingsView = SettingsItem | "pairing";

const isSettingsItem = (section: string | null): section is SettingsItem =>
  section !== null && section in ITEMS;

const resolveSettingsView = (section: string | null): SettingsView => {
  if (section === "pairing") {
    return "pairing";
  }
  return isSettingsItem(section) ? section : "password";
};

export const SettingsPage: React.FC = () => {
  const { t } = useTranslation();
  const { changeCurrentPassword } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const settingsLabel = t(KEYS.navigation.settings);
  const view = resolveSettingsView(searchParams.get("section"));
  const authorizationTarget =
    searchParams.get("intent") === "authorize-browser" &&
    searchParams.get("machineId") &&
    searchParams.get("machineName")
      ? {
          machineId: searchParams.get("machineId")!,
          machineName: searchParams.get("machineName")!,
        }
      : undefined;

  const returnToAgentBridges = (): void => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("section", "agent-bridges");
      next.delete("intent");
      next.delete("machineId");
      next.delete("machineName");
      return next;
    });
  };

  const searchFor = (item: SettingsItem): string => {
    const next = new URLSearchParams(searchParams);
    next.set("section", item);
    return next.toString();
  };

  const openPairing = (): void => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("section", "pairing");
      return next;
    });
  };

  if (view === "pairing") {
    return (
      <Box data-testid="settings-pairing-view">
        <PageBreadcrumbs
          items={[
            { label: settingsLabel, to: ".", isCurrent: false },
            { label: "Pairing", isCurrent: true },
          ]}
        />
        <DetailPageContainer maxWidth="md">
          <DetailPageHeader
            title={
              <Typography component="h1" variant="h4">
                {authorizationTarget
                  ? `Authorize this browser for ${authorizationTarget.machineName}`
                  : "Pair an Agent Bridge"}
              </Typography>
            }
          />
          <Box sx={{ px: 1.5, pb: 3 }}>
            <Button
              type="button"
              startIcon={<ArrowBackIcon />}
              onClick={returnToAgentBridges}
              data-testid="settings-pairing-back"
              sx={{ mb: 2 }}
            >
              Back to Settings
            </Button>
            <ClaimMachine
              initialCode={null}
              authorizationTarget={authorizationTarget}
              completionActionLabel="Return to settings"
              onCompletionAction={returnToAgentBridges}
            />
          </Box>
        </DetailPageContainer>
      </Box>
    );
  }

  return (
    <Box data-testid="settings-page">
      <PageBreadcrumbs
        items={[
          { label: settingsLabel, to: ".", isCurrent: false },
          {
            label: view === "conversations" ? t(ITEMS[view]) : ITEMS[view],
            isCurrent: true,
          },
        ]}
      />
      <DetailPageContainer maxWidth="lg">
        <DetailPageHeader
          title={
            <Typography
              component="h1"
              variant="h4"
              data-testid="settings-page-heading"
            >
              {settingsLabel}
            </Typography>
          }
        />
        <Stack
          direction={{ xs: "column", md: "row" }}
          spacing={{ xs: 1, md: 4 }}
          sx={{ px: 1.5, pb: 3 }}
        >
          <Box sx={{ width: { xs: "auto", md: 220 }, flexShrink: 0 }}>
            <SettingsMenu selected={view} searchFor={searchFor} />
          </Box>
          <Box sx={{ flex: 1, minWidth: 0 }} data-testid="settings-content">
            {view === "password" && (
              <PasswordSection onChangePassword={changeCurrentPassword} />
            )}
            {view === "passkeys" && <AccountPasskeysSection />}
            {view === "conversations" && <ConversationsSection />}
            {view === "agent-bridges" && (
              <Box component="section" data-testid="settings-machines-section">
                <Typography
                  variant="h6"
                  component="h2"
                  data-testid="settings-machines-heading"
                  gutterBottom
                >
                  Agent Bridges
                </Typography>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ mb: 2 }}
                >
                  Agent Bridges are Hey Hey CLIs that connect your computers so
                  they can run work. Passkeys authorize each Agent Bridge.
                </Typography>
                <MachinesList />
                <Button
                  type="button"
                  variant="outlined"
                  onClick={openPairing}
                  data-testid="settings-pair-machine-button"
                  sx={{ mt: 2 }}
                >
                  Pair an Agent Bridge
                </Button>
              </Box>
            )}
          </Box>
        </Stack>
      </DetailPageContainer>
    </Box>
  );
};
