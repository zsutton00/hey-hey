import { Alert, Stack } from "@mui/material";
import React, { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AgentSessionType,
  WorkStatus,
  type ProposalResponseDto,
  type TaskResponseDto,
} from "../../api";
import { usePathService } from "../../contexts/PathServiceContext";
import { useReadItemForSessionStart } from "../../data/hooks/useReadItemForSessionStart";
import { useWorkItems } from "../../data/hooks/useWorkItems";
import { TERMS } from "../../i18n/terminology";
import { log } from "../../utils/logger";
import { StartItemSessionDialogs } from "../AgentSession/StartItemSessionDialogs";
import { useStartItemSession } from "../AgentSession/useStartItemSession";
import { EntityActionButton } from "../EntityActionButton";

interface StartItemSessionActionProps {
  /** The approved proposal that created the item; it links to the session once started. */
  proposal: ProposalResponseDto;
  item: TaskResponseDto;
}

/** Opens the coding-session setup for an item an approved proposal created. */
export const StartItemSessionAction: React.FC<StartItemSessionActionProps> = ({
  proposal,
  item,
}) => {
  const { t } = useTranslation();
  const pathService = usePathService();
  const { organizationId, projectId, id: sourceProposalId } = proposal;
  const { id: itemId, name: itemName } = item;
  const [isChecking, setIsChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const readItem = useReadItemForSessionStart(organizationId, projectId);
  const { updateTask } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    { enabled: false },
  );

  const buildSessionPath = useCallback(
    (agentSessionId: string) =>
      pathService.taskAgentSession({
        projectId,
        taskId: itemId,
        agentSessionId,
        sourceProposalId,
      }),
    [pathService, projectId, itemId, sourceProposalId],
  );
  const handleActivate = useCallback(async () => {
    await updateTask(itemId, { status: WorkStatus.Active });
  }, [updateTask, itemId]);
  const { start, isCreating, isActivating, error, dialogs } =
    useStartItemSession({
      organizationId,
      projectId,
      itemId,
      itemName,
      buildSessionPath,
      onActivate: handleActivate,
    });

  const handleStart = async () => {
    setIsChecking(true);
    setCheckError(null);
    try {
      start(await readItem(itemId));
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      log.error("api", "proposal_item.start_check_failed", {
        proposalId: sourceProposalId,
        itemId,
        error: reason,
      });
      setCheckError(`${t("proposalNextStep.checkFailed")} ${reason}`);
    } finally {
      setIsChecking(false);
    }
  };

  const isBusy = isChecking || isCreating || isActivating;
  const shownError = checkError ?? error;

  return (
    <Stack spacing={1} alignItems="flex-start">
      <EntityActionButton
        data-testid="proposal-start-session"
        size="small"
        variant="contained"
        verb="start"
        noun={TERMS.Session}
        entityType="agent_session"
        agentSessionType={AgentSessionType.Coding}
        loading={isBusy}
        disabled={isBusy}
        onClick={() => void handleStart()}
      />
      {shownError ? (
        <Alert severity="error" data-testid="proposal-start-session-error">
          {shownError}
        </Alert>
      ) : null}
      <StartItemSessionDialogs {...dialogs} />
    </Stack>
  );
};
