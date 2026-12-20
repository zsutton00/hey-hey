import { monitorNodeLaunchIssues } from "@hey-hey/contracts/monitor-kind-policy";
import type { RuntimeSettingField } from "../AgentSession/ModelSelector";
import { Alert, Box, Button, keyframes } from "@mui/material";
import isEqual from "lodash/isEqual.js";
import { useState } from "react";
import type {
  ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto,
  TaskMonitorExecutionNodeLaunchConfiguration,
  WorkItemTypeMonitorKind,
} from "../../api";
import type { RuntimeModelCatalogSource } from "../AgentSession/useRuntimeModelCatalog";
import { useRuntimeModelCatalog } from "../AgentSession/useRuntimeModelCatalog";
import { getErrorMessage } from "../../utils/errorUtils";
import logger from "../../utils/logger";
import { TaskMonitorLaunchConfigurationFields } from "./TaskMonitorLaunchConfigurationFields";
import { launchConfigurationCatalogIssue } from "./taskMonitorLaunchCatalog";
import { TaskMonitorSettingsSection } from "./TaskMonitorPreStartSettings";
import { normalizeFastMode } from "./taskMonitorRuntimeSelection";
import { monitorWords, type MonitorWords } from "./monitorKindDisplay";

const applyPulse = keyframes`
  0% { box-shadow: 0 0 0 0 rgba(237, 108, 2, 0.55); }
  70% { box-shadow: 0 0 0 10px rgba(237, 108, 2, 0); }
  100% { box-shadow: 0 0 0 0 rgba(237, 108, 2, 0); }
`;

const countLabel = (count: number, words: MonitorWords): string =>
  count === 1 ? `1 ${words.item}` : `${count} ${words.items}`;

const resultMessage = (
  result: ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto,
  words: MonitorWords,
): string => {
  const updated = `Updated ${countLabel(result.updatedTaskIds.length, words)}.`;
  if (result.skippedTaskIds.length === 0) {
    return updated;
  }
  return `${updated} ${countLabel(result.skippedTaskIds.length, words)} already had a session and ${result.skippedTaskIds.length === 1 ? "was" : "were"} left unchanged.`;
};

/**
 * One session setup chosen once and written to every task that has no Agent
 * Session yet. The choice is a local draft: nothing is saved until the user
 * presses Apply, so the catalog reshaping the shown values never writes.
 */
export function TaskMonitorApplyToUnstartedTasks({
  seed,
  unstartedConfigurations,
  monitorKind,
  showMethod,
  visibleRuntimeFields,
  catalogSource,
  onApply,
}: {
  /** The starting draft, taken from a task that has not started. */
  seed: TaskMonitorExecutionNodeLaunchConfiguration;
  /** The saved setup of each task that has not started. */
  unstartedConfigurations: readonly TaskMonitorExecutionNodeLaunchConfiguration[];
  monitorKind: WorkItemTypeMonitorKind;
  showMethod: boolean;
  visibleRuntimeFields: ReadonlySet<RuntimeSettingField> | undefined;
  catalogSource: RuntimeModelCatalogSource | null;
  onApply: (
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto>;
}) {
  const catalog = useRuntimeModelCatalog(catalogSource);
  const words = monitorWords(monitorKind.display);
  const [draft, setDraft] = useState(seed);
  const [isApplying, setIsApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const catalogReady = catalog.status === "ready";
  const selected = normalizeFastMode(draft);
  const wouldChangeATask = unstartedConfigurations.some(
    (saved) => !isEqual(normalizeFastMode(saved), selected),
  );

  // Pending changes the user may not have noticed: the button turns amber and
  // pulses until the change is applied or the choice returns to what is saved.
  const needsApply = catalogReady && !isApplying && wouldChangeATask;

  const apply = async (): Promise<void> => {
    setError(null);
    setOutcome(null);
    if (!catalogReady || isApplying) {
      return;
    }

    const kindIssues = monitorNodeLaunchIssues(monitorKind, draft);
    if (kindIssues.length > 0) {
      setError(`The chosen session setup ${kindIssues.join(". ")}.`);
      return;
    }

    const configuration = normalizeFastMode(draft);
    // Normalizing drops a Fast mode the model doesn't offer. The user chose
    // "on", so say so instead of silently sending a setup without it.
    const droppedFastMode =
      draft.fastMode === true && configuration.fastMode === undefined;
    const issue = droppedFastMode
      ? "The chosen session setup Fast mode choice is not supported for the selected provider and model."
      : launchConfigurationCatalogIssue(
          configuration,
          "The chosen session setup",
        );
    if (issue) {
      logger.warn("data_hooks", "Default model apply rejected", {
        code: "TASK_MONITOR_DEFAULT_MODEL_UNSUPPORTED",
        cause: issue,
      });
      setError(issue);
      return;
    }

    setIsApplying(true);
    try {
      const result = await onApply(configuration);
      setOutcome(resultMessage(result, words));
    } catch (applyError) {
      const message = getErrorMessage(
        applyError,
        `The session setup could not be applied. No ${words.item} was changed.`,
      );
      logger.warn("data_hooks", "Default model apply failed", {
        code: "TASK_MONITOR_DEFAULT_MODEL_APPLY_FAILED",
        cause: message,
      });
      setError(message);
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <Box sx={{ pb: 0.5 }}>
      <TaskMonitorSettingsSection
        title="Default model"
        explanation={`Applies to ${words.items} that haven't started.`}
        testId="task-monitor-apply-unstarted"
      >
        <TaskMonitorLaunchConfigurationFields
          idPrefix="task-monitor-apply-unstarted"
          testIdPrefix="task-monitor-apply-unstarted-runtime"
          value={draft}
          allowedLaunchMethods={monitorKind.allowedLaunchMethods}
          runtimeAllowlist={monitorKind}
          showMethod={showMethod}
          visibleRuntimeFields={visibleRuntimeFields}
          catalogSource={catalogSource}
          disabled={isApplying}
          onChange={(patch) => {
            setDraft((current) => ({ ...current, ...patch }));
            setOutcome(null);
          }}
        />
        <Button
          variant="contained"
          size="small"
          color={needsApply ? "warning" : "primary"}
          sx={{
            alignSelf: "flex-end",
            ...(needsApply && {
              animation: `${applyPulse} 1.8s ease-out infinite`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }),
          }}
          data-testid="task-monitor-apply-unstarted-submit"
          data-needs-apply={needsApply ? "true" : "false"}
          disabled={!catalogReady || isApplying || !wouldChangeATask}
          onClick={() => void apply()}
        >
          Apply to {countLabel(unstartedConfigurations.length, words)}
        </Button>
        {error ? (
          <Alert
            severity="error"
            data-testid="task-monitor-apply-unstarted-error"
          >
            {error}
          </Alert>
        ) : null}
        {outcome ? (
          <Alert
            severity="success"
            data-testid="task-monitor-apply-unstarted-result"
          >
            {outcome}
          </Alert>
        ) : null}
      </TaskMonitorSettingsSection>
    </Box>
  );
}
