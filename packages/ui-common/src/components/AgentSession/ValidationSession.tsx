import { Alert, Button, Paper, Stack, Typography } from "@mui/material";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  AgentSessionStatus,
  EntityType,
  LocalPromptType,
  ValidationLaunchContextScopeEnum,
  type AgentSessionConfigValidationV1,
  type AgentSessionDto,
} from "../../api";
import { apiClient } from "../../clients/client.js";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { VERIFY_CHECK_PARAM, VerifyWalkthrough } from "../VerifyWalkthrough";
import { AgentConversationView } from "./AgentConversationView";
import { StartValidationDialog } from "./StartValidationDialog";
import { useAgentRunLifecycle } from "./useAgentRunLifecycle";
import { useLaunchRunOrchestration } from "./useLaunchRunOrchestration";
import {
  buildValidationWalkthroughPayload,
  type ValidationTarget,
} from "./useValidationLauncher";
import { useProjectAccess } from "../ProjectAccess";

export interface ValidationSessionProps {
  organizationId: string;
  projectId: string;
  agentSession: AgentSessionDto;
  taskData: WorkItemResponseDto | null;
  /** Leaves the walkthrough, back to where it was opened from. */
  onFinish: () => void;
}

const readValidationConfig = (
  agentSession: AgentSessionDto,
): AgentSessionConfigValidationV1 | null =>
  agentSession.config?.type === "VALIDATION" ? agentSession.config : null;

/**
 * What a session that never started would validate. Sessions created before the
 * target was saved carry only the Task they are attached to.
 */
const readUnstartedTarget = (
  agentSession: AgentSessionDto,
): ValidationTarget | null => {
  const config = readValidationConfig(agentSession);
  if (config) {
    return config.target;
  }
  const { entityType, entityId } = agentSession;
  return entityType === EntityType.Task && entityId
    ? {
        scope: ValidationLaunchContextScopeEnum.Task,
        entityId,
        taskId: entityId,
      }
    : null;
};

const TargetMissingAlert = () => {
  const { t } = useTranslation();
  return (
    <Alert severity="error" data-testid="validation-session-target-missing">
      {t("startValidation.targetMissing")}
    </Alert>
  );
};

/** A session that was created but never started: offers to start this same session. */
const UnstartedValidation = ({
  organizationId,
  projectId,
  agentSession,
  target,
}: {
  organizationId: string;
  projectId: string;
  agentSession: AgentSessionDto;
  target: ValidationTarget;
}) => {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const [starting, setStarting] = useState(false);

  return (
    <Paper
      variant="outlined"
      data-testid="validation-session-not-started"
      sx={{ p: 3 }}
    >
      <Stack spacing={1.5} alignItems="flex-start">
        <Typography variant="subtitle1">
          {t("startValidation.notStarted")}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t("startValidation.notStartedDetail")}
        </Typography>
        {startAgentSessions && (
          <Button
            variant="contained"
            data-testid="validation-session-start"
            onClick={() => setStarting(true)}
          >
            {t("startValidation.submit")}
          </Button>
        )}
      </Stack>
      {starting ? (
        <StartValidationDialog
          organizationId={organizationId}
          projectId={projectId}
          target={target}
          preferredMachineId={agentSession.machineId ?? null}
          session={agentSession}
          onStarted={() => setStarting(false)}
          onClose={() => setStarting(false)}
        />
      ) : null}
    </Paper>
  );
};

/** A started session: the walkthrough above its conversation. */
const StartedValidation = ({
  organizationId,
  projectId,
  agentSession,
  taskData,
  onFinish,
  config,
  conversationId,
}: ValidationSessionProps & {
  config: AgentSessionConfigValidationV1;
  conversationId: string;
}) => {
  // The Tests card links here with the Test the person chose to run.
  const [searchParams] = useSearchParams();
  const focusTestId = searchParams.get(VERIFY_CHECK_PARAM);
  const agentSessionId = agentSession.id;

  const launch = useLaunchRunOrchestration({
    organizationId,
    apiClient,
    projectId,
    agentSessionId,
    conversationId,
  });

  const context = useMemo(
    () => ({
      projectId,
      taskId: taskData?.id ?? null,
      ...(taskData?.name ? { taskName: taskData.name } : {}),
    }),
    [projectId, taskData?.id, taskData?.name],
  );

  const capturedAt = useRef(new Date().toISOString());
  const contextMetadata = useMemo(
    () => ({
      capturedAt: capturedAt.current,
      organizationId,
      projectId,
      agentSessionId,
      userComments: [],
      fileReferences: { resolved: [], unresolved: [] },
    }),
    [organizationId, projectId, agentSessionId],
  );

  const arm = useMemo(
    () => ({
      kind: "handler" as const,
      promptType: LocalPromptType.ValidationWalkthrough,
      payload: buildValidationWalkthroughPayload(config.target),
    }),
    [config.target],
  );

  const lifecycle = useAgentRunLifecycle({
    apiClient,
    enabled: true,
    organizationId,
    projectId,
    agentSessionId,
    agentSessionStatus: agentSession.status,
    agentSessionConversationId: conversationId,
    context,
    contextMetadata,
    arm,
    config,
    model: config.model,
    ...(agentSession.machineId ? { machineId: agentSession.machineId } : {}),
    // The start window starts the session; opening the page never does.
    deferInitialDispatch: true,
    launch,
  });

  const { sendUserMessage } = lifecycle;
  const sendToAgent = useCallback(
    async (text: string) => {
      const result = await sendUserMessage(text);
      if (!result.ok) {
        throw new Error(result.error);
      }
    },
    [sendUserMessage],
  );

  return (
    <Stack spacing={2}>
      <VerifyWalkthrough
        organizationId={organizationId}
        projectId={projectId}
        agentSessionId={agentSessionId}
        title={taskData?.name ?? agentSession.title}
        runId={lifecycle.runId}
        sessionMachineId={agentSession.machineId ?? null}
        onSendMessage={sendToAgent}
        onFinish={onFinish}
        focusTestId={focusTestId}
      />
      <AgentConversationView
        organizationId={organizationId}
        projectId={projectId}
        agentSessionId={agentSessionId}
        conversationId={conversationId}
        onStopRun={lifecycle.stopRun}
        stoppingRun={lifecycle.stoppingRun}
      />
    </Stack>
  );
};

export const ValidationSession = (props: ValidationSessionProps) => {
  const { organizationId, projectId, agentSession } = props;

  if (agentSession.status === AgentSessionStatus.NotStarted) {
    const target = readUnstartedTarget(agentSession);
    return target ? (
      <UnstartedValidation
        organizationId={organizationId}
        projectId={projectId}
        agentSession={agentSession}
        target={target}
      />
    ) : (
      <TargetMissingAlert />
    );
  }

  const config = readValidationConfig(agentSession);
  const { conversationId } = agentSession;
  if (!config || !conversationId) {
    return <TargetMissingAlert />;
  }

  return (
    <StartedValidation
      {...props}
      config={config}
      conversationId={conversationId}
    />
  );
};
