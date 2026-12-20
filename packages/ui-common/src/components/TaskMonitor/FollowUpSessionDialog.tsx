import uniq from "lodash/uniq.js";
import {
  Box,
  Chip,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  TaskMonitorFollowUpKind,
  type TaskMonitorFollowUp,
  type TaskMonitorFollowUpAddedEvidence,
} from "../../api";
import { usePathService } from "../../contexts";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { useWorkItems } from "../../data/hooks/useWorkItems";
import { FOLLOW_UP_SESSION_SURFACE_ID } from "../AgentSession/surfaceSelectionMemory";
import { FollowOnSessionDialog } from "../FollowOnSession/FollowOnSessionDialog";
import {
  followUpEvidenceEntries,
  followUpSourceTaskIds,
} from "./followUpSources";
import { buildFollowUpSessionPrompt } from "./followUpSessionPrompt";
import { FOLLOW_UP_KIND_LABELS } from "./followUpWorkItemDraft";
import {
  useFollowUpSessionPlace,
  type ChosenTaskRead,
} from "./useFollowUpSessionPlace";

const TEST_ID = "follow-up-session";

const KIND_COLORS = {
  [TaskMonitorFollowUpKind.ProblemFound]: "error",
  [TaskMonitorFollowUpKind.CheckToRun]: "info",
} as const;

function FollowUpPreview({
  projectId,
  followUp,
  position,
  taskName,
}: {
  projectId: string;
  followUp: TaskMonitorFollowUp;
  position: number;
  taskName: (taskId: string) => string | null;
}) {
  const pathService = usePathService();
  const sourceTaskIds = followUpSourceTaskIds(followUp);
  const evidenceHref = (evidence: TaskMonitorFollowUpAddedEvidence) =>
    evidence.messageId
      ? pathService.resolveMessageById({
          projectId,
          messageId: evidence.messageId,
        })
      : evidence.agentSessionId
        ? pathService.agentSession({
            projectId,
            agentSessionId: evidence.agentSessionId,
          })
        : null;

  return (
    <Box
      component="li"
      data-testid={`${TEST_ID}-follow-up`}
      data-follow-up-id={followUp.id}
      sx={{ listStyle: "none" }}
    >
      <Stack direction="row" useFlexGap gap={0.75} alignItems="flex-start">
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {position}.
        </Typography>
        <Chip
          size="small"
          color={KIND_COLORS[followUp.kind]}
          label={FOLLOW_UP_KIND_LABELS[followUp.kind]}
        />
        <Typography
          variant="body2"
          sx={{ fontWeight: 600, minWidth: 0, overflowWrap: "anywhere" }}
        >
          {followUp.summary}
        </Typography>
      </Stack>
      <Box
        component="dl"
        sx={{
          m: 0,
          mt: 0.5,
          pl: 2.5,
          display: "grid",
          gridTemplateColumns: "auto 1fr",
          columnGap: 1.5,
          rowGap: 0.25,
          typography: "body2",
          "& dt": { color: "text.secondary" },
          "& dd": { m: 0, overflowWrap: "anywhere" },
        }}
      >
        <dt>Why it didn&apos;t block</dt>
        <dd>{followUp.whyNotBlocking}</dd>
        <dt>What would settle it</dt>
        <dd>{followUp.settledBy}</dd>
        <dt>From</dt>
        <dd>
          {sourceTaskIds.map((taskId, index) => {
            const name = taskName(taskId);
            return (
              <Fragment key={taskId}>
                {index > 0 ? ", " : null}
                {name ? (
                  <Link href={pathService.task({ projectId, taskId })}>
                    {name}
                  </Link>
                ) : (
                  "A task outside this monitor's selection"
                )}
              </Fragment>
            );
          })}
        </dd>
        <dt>Evidence</dt>
        <dd>
          {followUpEvidenceEntries(followUp).map((evidence, index) => {
            const href = evidenceHref(evidence);
            const name =
              sourceTaskIds.length > 1 ? taskName(evidence.sourceTaskId) : null;
            return (
              <Box key={index}>
                {name ? `${name}: ` : null}
                {evidence.summary}
                {href ? (
                  <>
                    {" · "}
                    <Link href={href}>
                      {evidence.messageId ? "session message" : "session"}
                    </Link>
                  </>
                ) : null}
              </Box>
            );
          })}
        </dd>
      </Box>
    </Box>
  );
}

export interface FollowUpSessionDialogProps {
  organizationId: string;
  projectId: string;
  monitorId: string;
  /** The selected Open follow-ups, as they were when the window opened. */
  followUps: readonly TaskMonitorFollowUp[];
  /** The monitor's linked session for each Task it has started. */
  linkedSessionIds: ReadonlyMap<string, string>;
  /** The computer the monitor runs on, for a Task with no known session. */
  monitorMachineId: string | null;
  /** Called with the session once it has started; a failed start never calls it. */
  onStarted: (agentSessionId: string) => void;
  onClose: () => void;
}

/**
 * Starts one Quick session about every selected follow-up, on one of their
 * source Tasks and where that Task's session worked. It changes no follow-up;
 * the person resolves them afterwards, and the caller records the session.
 */
export function FollowUpSessionDialog({
  organizationId,
  projectId,
  monitorId,
  followUps,
  linkedSessionIds,
  monitorMachineId,
  onStarted,
  onClose,
}: FollowUpSessionDialogProps) {
  const { t } = useTranslation();
  const sourceTaskIds = useMemo(
    () => uniq(followUps.flatMap(followUpSourceTaskIds)),
    [followUps],
  );
  const [pickedTaskId, setPickedTaskId] = useState<string | null>(
    sourceTaskIds.length === 1 ? sourceTaskIds[0] : null,
  );
  const tasksRead = useWorkItems(organizationId, "task", projectId, undefined, {
    taskIds: sourceTaskIds,
    includeServiceRelations: true,
  });
  const taskById = (taskId: string): WorkItemResponseDto | null =>
    tasksRead.workItems.find((task) => task.id === taskId) ?? null;
  const taskName = (taskId: string) => taskById(taskId)?.name ?? null;

  const chosen = ((): ChosenTaskRead => {
    if (!pickedTaskId) {
      return { status: "unchosen" };
    }
    const task = taskById(pickedTaskId);
    if (task) {
      return { status: "loaded", task };
    }
    if (tasksRead.error) {
      return {
        status: "failed",
        reason: `task_read_failed: ${tasksRead.error.message}`,
      };
    }
    return tasksRead.isFetched
      ? { status: "failed", reason: "task_missing" }
      : { status: "loading" };
  })();

  const place = useFollowUpSessionPlace({
    organizationId,
    projectId,
    monitorId,
    followUps,
    chosen,
    linkedSessionId: pickedTaskId
      ? (linkedSessionIds.get(pickedTaskId) ?? null)
      : null,
    monitorMachineId,
  });
  const logContext = useMemo(
    () => ({ monitorId, followUpIds: followUps.map(({ id }) => id) }),
    [followUps, monitorId],
  );

  const workOn = (locked: boolean) => (
    <TextField
      select
      fullWidth
      size="small"
      label={t("followUpSession.workOn")}
      value={pickedTaskId ?? ""}
      disabled={locked}
      onChange={(event) => setPickedTaskId(event.target.value || null)}
      helperText={pickedTaskId ? undefined : t("followUpSession.chooseTask")}
      slotProps={{
        htmlInput: { "data-testid": `${TEST_ID}-work-on` },
      }}
    >
      {sourceTaskIds.map((taskId) => {
        const name = taskName(taskId);
        return (
          <MenuItem
            key={taskId}
            value={taskId}
            disabled={!name}
            data-testid={`${TEST_ID}-work-on-option`}
            data-task-id={taskId}
          >
            {name ??
              (tasksRead.isFetched
                ? t("followUpSession.taskUnavailable")
                : t("followUpSession.loadingTask"))}
          </MenuItem>
        );
      })}
    </TextField>
  );

  return (
    <FollowOnSessionDialog
      organizationId={organizationId}
      projectId={projectId}
      copy="followUpSession"
      testId={TEST_ID}
      surfaceId={FOLLOW_UP_SESSION_SURFACE_ID}
      ownerKey={`follow-up-session:${monitorId}:${followUps.map(({ id }) => id).join(",")}`}
      logEvent="follow_up_session"
      logContext={logContext}
      itemCount={followUps.length}
      place={place}
      choices={({ locked }) => workOn(locked)}
      preview={
        <Box
          component="ol"
          data-testid={`${TEST_ID}-follow-ups`}
          sx={{
            m: 0,
            p: 1.5,
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            bgcolor: "background.default",
            maxHeight: 320,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 1.5,
          }}
        >
          {followUps.map((item, index) => (
            <FollowUpPreview
              key={item.id}
              projectId={projectId}
              followUp={item}
              position={index + 1}
              taskName={taskName}
            />
          ))}
        </Box>
      }
      buildPrompt={(notes) =>
        buildFollowUpSessionPrompt({
          followUps,
          sourceTaskName: taskName,
          notes,
          notesHeading: t("followUpSession.notesHeading"),
        })
      }
      onStarted={onStarted}
      onClose={onClose}
    />
  );
}
