import {
  CapsuleAction,
  DiscussModal,
  discussColor,
  type GraphConversationLaunchInput,
  useEntityConversationLauncher,
  useFeatureTreeConversationLauncher,
} from "@hey-hey/ui-common/components";
import { EntityType } from "@hey-hey/contracts/api";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import React, { useCallback, useMemo, useState } from "react";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface DiscussFeatureTreeActionCapsuleProps {
  organizationId?: string;
  projectId?: string;
}

export const DiscussFeatureTreeActionCapsule: React.FC<
  DiscussFeatureTreeActionCapsuleProps
> = ({ organizationId, projectId }) => {
  const { startAgentSessions } = useProjectAccess();
  const [discussOpen, setDiscussOpen] = useState(false);
  const [isLaunchErrorDismissed, setIsLaunchErrorDismissed] = useState(false);

  const launcher = useFeatureTreeConversationLauncher({
    organizationId: organizationId ?? "",
    projectId: projectId ?? "",
  });
  // A chosen mode is a conversation about the project that its own agent runs.
  const modeLauncher = useEntityConversationLauncher({
    organizationId: organizationId ?? "",
    projectId: projectId ?? "",
  });
  const isLoading = launcher.isLoading || modeLauncher.isLoading;

  const handleClick = useCallback(() => {
    setIsLaunchErrorDismissed(false);
    modeLauncher.clearError();
    setDiscussOpen(true);
  }, [modeLauncher]);

  const conversationError = useMemo(
    () =>
      launcher.error && !isLaunchErrorDismissed
        ? { code: null, message: launcher.error }
        : null,
    [isLaunchErrorDismissed, launcher.error],
  );

  const handleClearSubmitError = useCallback(() => {
    setIsLaunchErrorDismissed(true);
    modeLauncher.clearError();
  }, [modeLauncher]);

  const handleClose = useCallback(() => {
    if (isLoading) return;
    setDiscussOpen(false);
  }, [isLoading]);

  const handleSubmit = useCallback(
    async (submission: GraphConversationLaunchInput): Promise<boolean> => {
      // Only the latest attempt's failure is shown.
      setIsLaunchErrorDismissed(!!submission.sessionMethod);
      modeLauncher.clearError();
      const ok =
        submission.sessionMethod && projectId
          ? await modeLauncher.launch({
              ...submission,
              context: {
                entityId: projectId,
                entityType: EntityType.Project,
              },
            })
          : await launcher.launch(submission);
      if (ok) {
        setDiscussOpen(false);
      }
      return ok;
    },
    [launcher, modeLauncher, projectId],
  );

  if (!startAgentSessions) {
    return null;
  }

  return (
    <>
      <CapsuleAction
        id="discuss-feature-tree"
        behavior="click"
        actionGroup="page"
        tier="page"
        order={10}
        icon={ChatBubbleOutlineIcon}
        label="Discuss"
        title="Discuss feature tree"
        onClick={handleClick}
        disabled={!projectId || !organizationId || isLoading}
        inProgress={isLoading}
        iconStyle={{ backgroundColor: discussColor, color: "#fff" }}
      />
      <DiscussModal
        open={discussOpen}
        onClose={handleClose}
        onSubmit={handleSubmit}
        walkthroughEntity={null}
        isLoading={isLoading}
        organizationId={organizationId}
        projectId={projectId}
        focalEntity={
          projectId
            ? {
                kind: "entity",
                entityType: EntityType.Project,
                entityId: projectId,
              }
            : { kind: "none" }
        }
        fileReferenceScope={null}
        submitError={modeLauncher.error ?? conversationError}
        onClearSubmitError={handleClearSubmitError}
      />
    </>
  );
};
