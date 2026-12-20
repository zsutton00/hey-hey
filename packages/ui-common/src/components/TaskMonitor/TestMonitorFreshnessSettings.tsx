import {
  Alert,
  Button,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TaskMonitorExecutionNodeLaunchConfiguration } from "../../api";
import { useSelectedTestComparisons } from "../../data/hooks/useTestRunFreshness";
import { TaskMonitorSettingsSection } from "./TaskMonitorPreStartSettings";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

type Decision = Pick<
  TaskMonitorExecutionNodeLaunchConfiguration,
  "testFreshnessAction" | "acceptedFreshnessRevision"
>;
type Action = NonNullable<Decision["testFreshnessAction"]>;

const actionLabels = {
  RUN_ANYWAY: "testRun.runAnyway",
  REGENERATE: "testRun.regenerateAndRun",
  SKIP: "testRun.leaveOut",
} as const;

export function TestMonitorFreshnessSettings({
  organizationId,
  projectId,
  nodes,
  onSave,
}: {
  organizationId: string;
  projectId: string;
  nodes: readonly TaskMonitorProjectedNode[];
  onSave: (decisions: Map<string, Decision>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [scriptAction, setScriptAction] = useState<Action>("REGENERATE");
  const [reviewAction, setReviewAction] = useState<Action>("RUN_ANYWAY");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const comparisons = useSelectedTestComparisons(
    organizationId,
    projectId,
    nodes.map((node) => node.taskId),
  );
  const decisions = new Map<string, Decision>();
  let reviews = 0;
  let scripts = 0;
  let missingScript = false;
  let saved = true;
  for (const [index, node] of nodes.entries()) {
    const comparison = comparisons[index]?.data;
    if (!comparison) {
      continue;
    }
    const review = comparison.changedItems.length > 0;
    const script = ["OLDER", "UNKNOWN"].includes(comparison.scriptState);
    if (!review && !script) {
      continue;
    }
    reviews += Number(review);
    scripts += Number(script);
    const action =
      review && reviewAction === "SKIP"
        ? "SKIP"
        : script
          ? scriptAction
          : reviewAction;
    if (
      action === "RUN_ANYWAY" &&
      comparison.scriptState === "UNKNOWN" &&
      !comparison.scriptCommit
    ) {
      missingScript = true;
    }
    decisions.set(node.taskId, {
      testFreshnessAction: action,
      acceptedFreshnessRevision: comparison.revision,
    });
    if (
      node.launchConfiguration.acceptedFreshnessRevision !==
        comparison.revision ||
      node.launchConfiguration.testFreshnessAction !== action
    ) {
      saved = false;
    }
  }
  const failed = comparisons.find((query) => query.error);
  if (failed?.error) {
    return <Alert severity="error">{failed.error.message}</Alert>;
  }
  if (!decisions.size) {
    return null;
  }
  const select = (
    label: string,
    current: Action,
    change: (action: Action) => void,
    actions: Action[],
  ) => (
    <TextField
      select
      size="small"
      label={label}
      value={current}
      onChange={(event) => {
        const action = actions.find(
          (candidate) => candidate === event.target.value,
        );
        if (action) {
          change(action);
        }
      }}
    >
      {actions.map((action) => (
        <MenuItem key={action} value={action}>
          {t(actionLabels[action])}
        </MenuItem>
      ))}
    </TextField>
  );
  const handleSave = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await onSave(decisions);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t("testRun.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <TaskMonitorSettingsSection
      title={t("testRun.behindTitle")}
      explanation={t("testRun.behindExplanation")}
      testId="monitor-tests-behind"
    >
      <Stack spacing={1}>
        {scripts > 0 &&
          select(t("testRun.scriptBehind"), scriptAction, setScriptAction, [
            "REGENERATE",
            "RUN_ANYWAY",
            "SKIP",
          ])}
        {reviews > 0 &&
          select(t("testRun.needsReview"), reviewAction, setReviewAction, [
            "RUN_ANYWAY",
            "SKIP",
          ])}
        {missingScript && <Typography>{t("testRun.scriptUnknown")}</Typography>}
        {error && <Alert severity="error">{error}</Alert>}
        <Button
          data-testid="monitor-apply-freshness"
          disabled={
            saved ||
            saving ||
            missingScript ||
            comparisons.some((query) => query.isFetching)
          }
          onClick={handleSave}
        >
          {t(saved ? "testRun.decisionsSaved" : "testRun.applyChoices")}
        </Button>
      </Stack>
    </TaskMonitorSettingsSection>
  );
}
