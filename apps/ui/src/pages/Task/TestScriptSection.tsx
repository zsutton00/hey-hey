import { Box, Button, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { useLeafTestRunContext } from "./LeafTestRunContext";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

const formatVersion = (version: string): string => {
  const date = new Date(version);
  return Number.isNaN(date.getTime()) ? version : date.toLocaleString();
};

/** A leaf Test's script: where it lives, what it was made from, and Regenerate. */
export function TestScriptSection() {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const run = useLeafTestRunContext();
  const freshness = run?.freshness;
  if (!run || !freshness) {
    return null;
  }

  const { scriptState } = freshness;
  const madeFrom =
    scriptState === "UNKNOWN" || !freshness.scriptVersion
      ? t("testPage.scriptMadeFromUnknown")
      : t(
          scriptState === "CURRENT"
            ? "testPage.scriptMadeFromCurrent"
            : "testPage.scriptMadeFromOlder",
          { version: formatVersion(freshness.scriptVersion) },
        );
  const rows = [
    { label: t("testPage.scriptFile"), value: freshness.scriptPath },
    { label: t("testPage.scriptMadeFrom"), value: madeFrom },
    {
      label: t("testPage.scriptCommit"),
      value:
        freshness.scriptCommit ??
        (freshness.scriptPath ? t("testRun.scriptNotSaved") : undefined),
    },
  ];

  return (
    <Box data-testid="test-script-section" data-state={scriptState}>
      <Typography variant="subtitle1" fontWeight={600} gutterBottom>
        {t("testPage.scriptTitle")}
      </Typography>
      {scriptState === "NONE" ? (
        <Typography variant="body2" color="text.secondary">
          {t("testPage.scriptEmpty")}
        </Typography>
      ) : (
        <Stack gap={1} alignItems="flex-start">
          <Box
            component="dl"
            sx={{
              display: "grid",
              gridTemplateColumns: "auto 1fr",
              columnGap: 1.5,
              rowGap: 0.5,
              m: 0,
            }}
          >
            {rows.map(({ label, value }) =>
              value ? (
                <Box key={label} sx={{ display: "contents" }}>
                  <Typography
                    component="dt"
                    variant="body2"
                    color="text.secondary"
                  >
                    {label}
                  </Typography>
                  <Typography
                    component="dd"
                    variant="body2"
                    sx={{
                      m: 0,
                      fontFamily: "monospace",
                      wordBreak: "break-all",
                    }}
                  >
                    {value}
                  </Typography>
                </Box>
              ) : null,
            )}
          </Box>
          {startAgentSessions && (
            <Button
              size="small"
              variant="outlined"
              data-testid="test-script-regenerate"
              disabled={!run.canOpen || run.launching}
              onClick={run.handleRegenerate}
            >
              {t("testPage.regenerate")}
            </Button>
          )}
        </Stack>
      )}
    </Box>
  );
}
