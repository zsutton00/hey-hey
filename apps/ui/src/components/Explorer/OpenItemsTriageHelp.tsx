import { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useTranslation } from "react-i18next";
import { OpenItemsTriageMode } from "@hey-hey/contracts/api";
import {
  AgentBridgeRecoveryNotice,
  RuntimeModelSelector,
  type OpenItemsTriageRunOptions,
} from "@hey-hey/ui-common/components";
import { useOpenItemsTriageChoice } from "./useOpenItemsTriageChoice";

export const TRIAGE_HELP_DESCRIPTION_ID = "open-items-triage-help-description";

/**
 * The start screen every opening shows; nothing runs until a mode button is
 * pressed, and neither can be until the machine and model are chosen. It holds
 * the guidance and choice being made — the review owner keeps what a review
 * starts with.
 */
export function OpenItemsTriageHelp({
  organizationId,
  projectId,
  onRun,
}: {
  organizationId: string;
  projectId: string;
  onRun: (options: OpenItemsTriageRunOptions) => void;
}) {
  const { t } = useTranslation();
  const [guidance, setGuidance] = useState("");
  const { picker, choice, machinesError, unreadyMachines } =
    useOpenItemsTriageChoice(organizationId, projectId);
  const handleRun = (mode: OpenItemsTriageMode) => {
    if (choice) {
      onRun({ mode, guidance, ...choice });
    }
  };
  return (
    <Stack
      data-testid="open-items-triage-help"
      alignItems="center"
      spacing={2}
      sx={{ maxWidth: 440, width: "100%", mx: "auto", py: 3 }}
    >
      <Typography
        aria-hidden
        sx={{ fontSize: 28, lineHeight: 1, color: "text.secondary" }}
      >
        ✦
      </Typography>
      <Box id={TRIAGE_HELP_DESCRIPTION_ID} sx={{ width: "100%" }}>
        <Typography sx={{ fontWeight: 600, textAlign: "center", mb: 1.5 }}>
          {t("triage.help.lead", "Run an agent to tidy up your Open Items.")}
        </Typography>
        <Box component="ul" sx={{ m: 0, pl: 3, color: "text.secondary" }}>
          <li>
            {t("triage.help.removes", "Removes items you no longer need")}
          </li>
          <li>{t("triage.help.groups", "Groups related items together")}</li>
          <li>{t("triage.help.tracks", "Tracks ongoing work on a Goal")}</li>
        </Box>
      </Box>
      <TextField
        multiline
        minRows={3}
        fullWidth
        value={guidance}
        onChange={(event) => setGuidance(event.target.value)}
        label={t("triage.help.guidanceLabel", "Guidance (optional)")}
        placeholder={t(
          "triage.help.guidancePlaceholder",
          "Tell the agent what to focus on",
        )}
        slotProps={{
          htmlInput: { "data-testid": "triage-start-guidance-input" },
        }}
      />
      <Stack
        spacing={1}
        data-testid="triage-start-model-picker"
        sx={{ width: "100%", minWidth: 0 }}
      >
        {machinesError ? (
          <Alert severity="error" data-testid="triage-start-machines-error">
            {t("triage.help.machinesUnavailable", {
              cause: machinesError.message,
              defaultValue:
                "Your machines could not be loaded, so cleanup cannot start. {{cause}}",
            })}
          </Alert>
        ) : (
          <>
            <RuntimeModelSelector {...picker} />
            {unreadyMachines && (
              <AgentBridgeRecoveryNotice
                state={unreadyMachines}
                presentation="inline"
                testId="triage-start-machine-recovery"
              />
            )}
          </>
        )}
      </Stack>
      <Stack
        direction={{ xs: "column", sm: "row" }}
        spacing={1.5}
        justifyContent="center"
        sx={{ width: "100%" }}
      >
        <Button
          data-testid="triage-start-tidy-up"
          variant="contained"
          disabled={!choice}
          onClick={() => handleRun(OpenItemsTriageMode.TidyUp)}
        >
          {t("triage.help.tidyUp", "Tidy up")}
        </Button>
        <Button
          data-testid="triage-start-spring-cleaning"
          variant="outlined"
          disabled={!choice}
          onClick={() => handleRun(OpenItemsTriageMode.SpringCleaning)}
        >
          {t("triage.help.springCleaning", "Spring cleaning")}
        </Button>
      </Stack>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ textAlign: "center" }}
        data-testid="triage-start-mode-hint"
      >
        {t(
          "triage.help.springCleaningHint",
          "Spring cleaning is a more aggressive pass that suggests closing items you have not viewed in a while.",
        )}
      </Typography>
    </Stack>
  );
}
