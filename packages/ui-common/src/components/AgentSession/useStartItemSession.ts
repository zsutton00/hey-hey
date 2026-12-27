import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { AgentSessionType, EntityType } from "../../api";
import { toOpenApiProjectId } from "../../clients/contractIdentifierAdapters";
import { useCreateAgentSession } from "../../data/hooks/useCreateAgentSession";
import type { ItemForSessionStart } from "../../data/hooks/useReadItemForSessionStart";
import {
  cancelTaskSessionLaunch,
  continueTaskSessionLaunch,
  startTaskSessionLaunch,
  type TaskSessionLaunchState,
} from "./itemSessionPreflight";
import type { StartItemSessionDialogsProps } from "./StartItemSessionDialogs";

export interface UseStartItemSessionInput {
  organizationId: string;
  projectId: string;
  itemId: string;
  itemName?: string;
  /** Where the new session is set up; nothing runs until the person starts it there. */
  buildSessionPath: (agentSessionId: string) => string;
  /** Sets the item to Active. Without it, an item in the backlog is not asked about. */
  onActivate?: () => Promise<void>;
}

export interface UseStartItemSessionResult {
  /** Checks the item as it is now, then opens the coding-session setup. */
  start: (
    item: Pick<ItemForSessionStart, "type" | "relatedEntities"> & {
      status?: ItemForSessionStart["status"];
    },
  ) => void;
  isCreating: boolean;
  isActivating: boolean;
  error: string | null;
  dialogs: StartItemSessionDialogsProps;
}

/**
 * Starts a coding session for an item, wherever the start is offered: warns
 * about unfinished dependencies, offers to activate an item still in the
 * backlog, then creates the session and opens its setup.
 */
export const useStartItemSession = ({
  organizationId,
  projectId,
  itemId,
  itemName,
  buildSessionPath,
  onActivate,
}: UseStartItemSessionInput): UseStartItemSessionResult => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { mutate: createAgentSession } = useCreateAgentSession();
  const [launchState, setLaunchState] = useState<TaskSessionLaunchState>({
    kind: "idle",
  });
  const [needsActivation, setNeedsActivation] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createSession = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const session = await createAgentSession({
        organizationId,
        agentSession: {
          projectId: toOpenApiProjectId(projectId),
          sessionDate: new Date().toISOString(),
          title: itemName || undefined,
          entityType: EntityType.Task,
          entityId: itemId,
          type: AgentSessionType.Coding,
        },
      });
      navigate(buildSessionPath(session.id));
    } catch (createError) {
      setError(
        createError instanceof Error
          ? createError.message
          : t(
              "codingSessions.errorStartSession",
              "Failed to start coding session.",
            ),
      );
    } finally {
      setLaunchState(cancelTaskSessionLaunch());
    }
  }, [
    buildSessionPath,
    createAgentSession,
    itemId,
    itemName,
    navigate,
    organizationId,
    projectId,
    t,
  ]);

  const applyLaunchState = (nextState: TaskSessionLaunchState): void => {
    setLaunchState(nextState);
    if (nextState.kind === "creating") {
      void createSession();
    }
  };

  const start: UseStartItemSessionResult["start"] = ({
    type,
    status,
    relatedEntities,
  }) => {
    const taskNeedsActivation = status === "BACKLOG" && Boolean(onActivate);
    setError(null);
    setNeedsActivation(taskNeedsActivation);
    applyLaunchState(
      startTaskSessionLaunch({
        relatedEntities,
        taskNeedsActivation,
        taskType: type,
      }),
    );
  };

  const handleActivate = async (): Promise<void> => {
    setIsActivating(true);
    setError(null);
    try {
      await onActivate?.();
      applyLaunchState({ kind: "creating" });
    } catch (statusError) {
      setError(
        statusError instanceof Error
          ? statusError.message
          : t(
              "codingSessions.errorUpdateTaskStatus",
              "Failed to update task status.",
            ),
      );
    } finally {
      setIsActivating(false);
    }
  };

  const handleCancel = (): void => {
    if (!isActivating) {
      setLaunchState(cancelTaskSessionLaunch());
    }
  };

  return {
    start,
    isCreating: launchState.kind === "creating",
    isActivating,
    error,
    dialogs: {
      unfinishedDependencies:
        launchState.kind === "dependencyWarning"
          ? launchState.dependencies
          : [],
      isBacklogDialogOpen: launchState.kind === "inactiveTaskCheck",
      isActivating,
      onContinue: () =>
        applyLaunchState(
          continueTaskSessionLaunch(launchState, needsActivation),
        ),
      onActivate: () => void handleActivate(),
      onCancel: handleCancel,
    },
  };
};
