import type { ConversationSourceCard } from "../../AgentSession/operations/launchAgentSession";
import SyncAlt from "@mui/icons-material/SyncAlt";
import { Chip, Stack, Typography } from "@mui/material";
import React, { useCallback, useMemo } from "react";
import {
  ReportType,
  type CodingResearchUpdate,
  type ReportDto,
} from "../../../api";
import {
  toOpenApiConversationId,
  toOpenApiMessageId,
} from "../../../clients/contractIdentifierAdapters";
import { usePathService } from "../../../contexts";
import { MachinePicker } from "../../AgentSession/MachinePicker";
import { SessionErrorAlert } from "../../AgentSession/SessionErrorAlert";
import { supportsFastMode } from "../../AgentSession/capabilityCatalog";
import { useMachineResolution } from "../../AgentSession/runtime/coding/useMachineResolution";
import { DISCUSS_SURFACE_ID } from "../../AgentSession/surfaceSelectionMemory";
import { useSurfaceSelection } from "../../AgentSession/useSurfaceSelection";
import type { EntityConversationProjectAssistantConfig } from "../../InteractionComponent/graphConversationLaunchInput";
import { useEntityConversationLauncher } from "../../InteractionComponent/useEntityConversationLauncher";
import { narrowReportPayload } from "../../Reports/viewer/rendererContract";
import {
  buildProposedUpdateDiscussionPrompt,
  buildProposedUpdateKeys,
} from "../../Reports/viewer/codingResearchProposedUpdate";
import {
  createCodingResearchFrameModel,
  getCodingResearchFocalNode,
  type CodingResearchFrameNode,
} from "../../Reports/viewer/codingResearchReportModel";
import { MarkdownRenderer } from "../../shared/MarkdownRenderer";
import {
  ConversationCard,
  ConversationCardRelatedRows,
  ConversationCardSection,
  DiscussCircleControl,
} from "../Card";
import { OpenSessionControl } from "../Card/OpenSessionControl";
import { startedCardSessionId } from "../../FollowOnSession/cardSessions";
import { useConversationContext } from "./ConversationContext";
import { useProjectAccess } from "../../ProjectAccess";

const PROJECT_ASSISTANT_DISABLED = {
  enabled: false,
} as const satisfies EntityConversationProjectAssistantConfig;

const OPERATION_LABELS: Record<CodingResearchUpdate["type"], string> = {
  add: "Add",
  remove: "Remove",
  update: "Update",
};

/** What a conversation message knows that its update cards need. */
export interface ProposedUpdateCardContext {
  messageId: string;
  conversationId: string;
  organizationId: string;
  projectId: string;
}

export interface ReportProposedUpdatesProps {
  report: ReportDto;
  context: ProposedUpdateCardContext;
}

/**
 * Project Assistant's proposed updates as one card each, placed after the
 * report message in the order it gave them. Written reports and reports
 * without updates render nothing.
 */
export const ReportProposedUpdates: React.FC<ReportProposedUpdatesProps> = ({
  report,
  context,
}) => {
  const payload =
    report.reportType === ReportType.CodingResearch
      ? narrowReportPayload(report)
      : null;
  if (
    !payload ||
    payload.reportType !== ReportType.CodingResearch ||
    payload.format === "SUBAGENT_PARENT"
  ) {
    return null;
  }

  const updates = payload.updates ?? [];
  if (updates.length === 0) {
    return null;
  }

  return (
    <ProposedUpdateCards
      context={context}
      frame={payload.frame}
      report={report}
      updates={updates}
    />
  );
};

interface ProposedUpdateCardsProps {
  report: ReportDto;
  context: ProposedUpdateCardContext;
  updates: CodingResearchUpdate[];
  /** The report's saved research frame, not yet validated. */
  frame: unknown;
}

const ProposedUpdateCards: React.FC<ProposedUpdateCardsProps> = ({
  report,
  context,
  updates,
  frame,
}) => {
  const focalNode = useMemo(
    () =>
      getCodingResearchFocalNode(
        createCodingResearchFrameModel(frame, report.id),
      ),
    [frame, report.id],
  );
  const keys = useMemo(
    () => buildProposedUpdateKeys(context.messageId, report.id, updates),
    [context.messageId, report.id, updates],
  );

  return (
    <Stack spacing={1.5} data-testid="report-proposed-updates">
      {updates.map((update, index) => (
        <ProposedUpdateCard
          context={context}
          decisionKey={keys[index]}
          focalNode={focalNode}
          key={keys[index]}
          report={report}
          update={update}
        />
      ))}
    </Stack>
  );
};

interface ProposedUpdateCardProps {
  report: ReportDto;
  context: ProposedUpdateCardContext;
  update: CodingResearchUpdate;
  decisionKey: string;
  focalNode: CodingResearchFrameNode | null;
}

const ProposedUpdateCard: React.FC<ProposedUpdateCardProps> = ({
  report,
  context,
  update,
  decisionKey,
  focalNode,
}) => {
  const { startAgentSessions } = useProjectAccess();
  const { suggestionDecisions } = useConversationContext();
  const sessionId = startedCardSessionId(suggestionDecisions, decisionKey);
  const paths = usePathService();
  const sessionPath = sessionId
    ? paths.agentSession({
        projectId: context.projectId,
        agentSessionId: sessionId,
      })
    : null;

  const targetRows = update.targets.map((target) => ({
    key: `${target.entityType}-${target.entityId}`,
    mention: {
      entityType: target.entityType,
      entityId: target.entityId,
      entityName: target.title,
    },
  }));

  return (
    <ConversationCard
      chips={
        <Chip
          data-testid="proposed-update-operation"
          label={OPERATION_LABELS[update.type]}
          size="small"
          variant="outlined"
        />
      }
      data-testid="proposed-update-card"
      icon={<SyncAlt fontSize="small" />}
      kindLabel="Project sync · Proposed update"
      lead={
        <>
          {/* Inline, so the Discuss control follows the last line of text. */}
          <MarkdownRenderer
            allowMentionEscapes
            sx={{
              display: "inline",
              "& > p:last-child": { display: "inline" },
            }}
          >
            {update.description}
          </MarkdownRenderer>
          {sessionPath ? (
            <OpenSessionControl
              testId="proposed-update-session-link"
              to={sessionPath}
            />
          ) : startAgentSessions && report.projectId && focalNode ? (
            <ProposedUpdateDiscussAction
              focalNode={focalNode}
              sourceCard={{
                kind: "PROJECT_ASSISTANT_UPDATE",
                conversationId: toOpenApiConversationId(context.conversationId),
                suggestionId: decisionKey,
                sourceMessageId: toOpenApiMessageId(context.messageId),
              }}
              projectId={report.projectId}
              report={report}
              update={update}
            />
          ) : null}
        </>
      }
      tone={{ role: "projectSync" }}
    >
      <ConversationCardSection label="Reason">
        <MarkdownRenderer allowMentionEscapes>{update.reason}</MarkdownRenderer>
      </ConversationCardSection>
      {targetRows.length > 0 ? (
        <div data-testid="proposed-update-targets">
          <ConversationCardSection label="Affects">
            <ConversationCardRelatedRows rows={targetRows} />
          </ConversationCardSection>
        </div>
      ) : null}
    </ConversationCard>
  );
};

interface ProposedUpdateDiscussActionProps {
  report: ReportDto;
  update: CodingResearchUpdate;
  focalNode: CodingResearchFrameNode;
  projectId: string;
  sourceCard: ConversationSourceCard;
}

const ProposedUpdateDiscussAction: React.FC<
  ProposedUpdateDiscussActionProps
> = ({ report, update, focalNode, projectId, sourceCard }) => {
  const launcher = useEntityConversationLauncher({
    organizationId: report.organizationId,
    projectId,
  });
  const {
    isReady: isMachineInventoryReady,
    machines,
    mode: machineMode,
    selectedMachine,
    setSelectedMachineId,
  } = useMachineResolution();
  const selectedMachineId = selectedMachine?.machineId ?? null;
  const catalogSource = useMemo(
    () =>
      selectedMachineId
        ? {
            organizationId: report.organizationId,
            projectId,
            machineId: selectedMachineId,
          }
        : null,
    [projectId, report.organizationId, selectedMachineId],
  );
  const { selection } = useSurfaceSelection({
    surfaceId: DISCUSS_SURFACE_ID,
    catalogSource,
    resetKey: null,
  });
  const prompt = useMemo(
    () => buildProposedUpdateDiscussionPrompt(report, update),
    [report, update],
  );

  const handleLaunch = useCallback(async () => {
    if (!selectedMachine || !selection) {
      return;
    }

    launcher.clearError();
    await launcher.launch({
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort,
      machineId: selectedMachine.machineId,
      ...(supportsFastMode(selection.provider, selection.model)
        ? { fastMode: selection.fastMode ?? false }
        : {}),
      prompt,
      projectAssistant: PROJECT_ASSISTANT_DISABLED,
      context: {
        entityId: focalNode.id,
        entityType: focalNode.entityType,
        entityTitle: focalNode.title,
      },
      sourceCard,
    });
  }, [focalNode, launcher, sourceCard, prompt, selectedMachine, selection]);

  const hasNoMachine = isMachineInventoryReady && machineMode === "zero";
  const showsDetails =
    machineMode === "many" || hasNoMachine || launcher.error !== null;

  return (
    <>
      <DiscussCircleControl
        disabled={
          !isMachineInventoryReady ||
          selectedMachine === null ||
          selection === null
        }
        isStarting={launcher.isLoading}
        label="Discuss this change"
        onDiscuss={() => void handleLaunch()}
        testId="proposed-update-discuss"
      />
      {showsDetails ? (
        <Stack
          alignItems="flex-start"
          spacing={1}
          sx={{ mt: 1, fontWeight: 400 }}
        >
          {machineMode === "many" ? (
            <MachinePicker
              disabled={launcher.isLoading}
              machines={machines}
              mobileMode="editor"
              onSelect={setSelectedMachineId}
              selectedMachineId={selectedMachine?.machineId ?? null}
            />
          ) : null}
          {hasNoMachine ? (
            <Typography color="error" variant="caption">
              Connect or pair a CLI machine to discuss this change.
            </Typography>
          ) : null}
          {launcher.error ? (
            <SessionErrorAlert
              error={launcher.error.message}
              errorCode={launcher.error.code}
              onDismiss={launcher.clearError}
            />
          ) : null}
        </Stack>
      ) : null}
    </>
  );
};
