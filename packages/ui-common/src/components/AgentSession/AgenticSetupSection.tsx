import type { RunAttachmentReference } from "../../api";
import type {
  AgentProvider,
  ReasoningEffort,
  SessionMethodSelection,
} from "./runtime";
import { useCallback, useMemo } from "react";
import { Stack } from "@mui/material";
import { useAgenticSetupSectionState } from "./useAgenticSetupSectionState";
import { AgentSetupView } from "../AgentSessions";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import {
  listCompatibleSessionMethods,
  listSessionMethodsWithoutWorkItem,
} from "../../agents/coordination/sessionMethodRegistry";
import { useProjectModeCatalog } from "../../data/hooks/useProjectModeCatalog";
import { useDesignCoverage } from "../../data/hooks/useDesignCoverage";
import { useFocalFeatureIds } from "../../data/hooks/useFocalFeatureIds";
import { ProjectModePlace } from "../../api";
import { useModalService } from "../../contexts/ModalService";
import { useGuidedWalkthroughControls } from "../GuidedWalkthrough";
import { buildAddServiceWalkthrough } from "../Help/buildAddServiceWalkthrough";
import { getDeployment } from "../../services/runtimeConfig";
import { useBranchNameSuggester } from "./runtime/hooks/useBranchNameSuggester";

export interface SessionLaunchOptions {
  provider: AgentProvider | null;
  model: string | null;
  reasoningEffort: ReasoningEffort | null;
  fastMode?: boolean;
  machineId?: string;
}

interface AgenticSetupSectionProps {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  userId: string | null;
  boundServiceId: string | null;
  taskServiceIds?: string[];
  boundProvider: AgentProvider | null;
  lockedWorktreeBranch?: string | null;
  skipServiceSelection?: boolean;
  onPromptSubmitted: (
    sessionMethodSelection: SessionMethodSelection,
    launchOptions: SessionLaunchOptions,
    promptDraft: string,
    attachments: RunAttachmentReference[],
  ) => void;
  /** Receives the computer already chosen in this setup, if any. */
  onLaunchValidation?: (machineId: string | null) => Promise<void> | void;
  /**
   * Task the session was launched against. Surfaced in the unified setup so
   * the user has task context visible while configuring the kickoff prompt.
   * Optional — surfaces without a task (Discuss-style launches) omit it.
   */
  taskData?: WorkItemResponseDto | null;
}

export const AgenticSetupSection = ({
  organizationId,
  projectId,
  agentSessionId,
  userId,
  boundServiceId,
  taskServiceIds = [],
  boundProvider,
  lockedWorktreeBranch,
  skipServiceSelection,
  onPromptSubmitted,
  onLaunchValidation,
  taskData = null,
}: AgenticSetupSectionProps) => {
  const { workItemTypeDefinition } = useWorkItemTypeByKey(
    organizationId,
    projectId,
    taskData?.type,
  );
  const compatibleSessionMethods = useMemo(() => {
    const methods = !taskData
      ? listSessionMethodsWithoutWorkItem()
      : workItemTypeDefinition
        ? listCompatibleSessionMethods(workItemTypeDefinition.key)
        : [];
    // Temporary: remove once Plan Mode runs on local installations.
    return getDeployment() === "local"
      ? methods.filter((method) => method !== "plan")
      : methods;
  }, [taskData, workItemTypeDefinition]);
  const focalFeatures = useFocalFeatureIds({
    organizationId,
    projectId,
    workItem: taskData ?? null,
  });
  const projectModeCatalog = useProjectModeCatalog({
    organizationId,
    projectId,
    place: ProjectModePlace.CodingSession,
    effectiveWorkItemTypeKey: workItemTypeDefinition?.key ?? null,
    focalFeatureIds: focalFeatures.featureIds,
  });
  const offersDesign = compatibleSessionMethods.includes("design");
  const designCoverage = useDesignCoverage({
    organizationId,
    projectId,
    workItem: offersDesign ? taskData : null,
  });
  const {
    setup,
    attachments,
    primaryServices,
    additionalServices,
    canStart,
    recoveryState,
    mode,
    machines,
    selectedMachine,
    setSelectedMachineId,
    handleSubmitPrompt,
    submittingPrompt,
    handleStartValidation,
    startingValidation,
    pingError,
    pingingMachine,
    launchError,
  } = useAgenticSetupSectionState({
    organizationId,
    projectId,
    agentSessionId,
    userId,
    boundServiceId,
    taskServiceIds,
    boundProvider,
    lockedWorktreeBranch,
    skipServiceSelection,
    onPromptSubmitted,
    onLaunchValidation,
    compatibleSessionMethods,
    projectModeCatalog: projectModeCatalog.catalog,
  });

  const suggestBranchName = useBranchNameSuggester({
    organizationId,
    projectId,
    machineId: selectedMachine?.machineId ?? null,
    workItemName: taskData?.name ?? null,
  });

  const modals = useModalService();
  const walkthroughs = useGuidedWalkthroughControls();
  const handleAddService = useCallback((): void => {
    if (modals === null) return;
    // The services list refreshes from the create mutation; setup state is
    // untouched, so the new Service simply appears in the list.
    modals.showCreateService({
      projectId,
      onClose: () => walkthroughs?.exitWalkthrough(),
    });
    walkthroughs?.startWalkthrough(buildAddServiceWalkthrough());
  }, [modals, projectId, walkthroughs]);

  return (
    <Stack
      spacing={2}
      inert={submittingPrompt || pingingMachine || setup.starting}
    >
      <AgentSetupView
        promptAttachments={attachments}
        step={setup.step}
        primaryServices={primaryServices}
        additionalServices={additionalServices}
        loadingServices={setup.loadingServices}
        servicesError={setup.servicesError}
        selectedServiceId={setup.selectedServiceId}
        selectedServiceIds={setup.selectedServiceIds}
        isMultiServiceMode={setup.isMultiServiceMode}
        serviceSelectionLocked={Boolean(
          boundServiceId &&
          setup.services.some((service) => service.id === boundServiceId),
        )}
        onSelectService={setup.selectService}
        onToggleService={setup.toggleService}
        onContinueToSelection={setup.goToSelection}
        onBackToSessionMethod={setup.goToSessionMethod}
        sessionMethod={setup.sessionMethodSelection.method ?? null}
        onSelectSessionMethod={setup.selectSessionMethod}
        compatibleSessionMethods={compatibleSessionMethods}
        projectModeCatalog={projectModeCatalog.catalog}
        projectModeCatalogLoading={projectModeCatalog.isLoading}
        projectModeCatalogError={projectModeCatalog.error?.message ?? null}
        onSelectProjectMode={setup.selectProjectMode}
        projectModeSelection={setup.projectModeSelection}
        recoveryState={recoveryState}
        repositoryPaths={setup.repositoryPaths}
        lockedWorktreeBranch={setup.lockedWorktreeBranch}
        servicePlaces={setup.servicePlaces}
        suggestBranchName={suggestBranchName}
        onBranchQueryChange={setup.setBranchQuery}
        sessionPlaceChoice={setup.sessionPlaceChoice}
        perServicePlaceChoices={setup.perServicePlaceChoices}
        onChangeSessionPlace={setup.setSessionPlaceChoice}
        onChangeServicePlace={setup.setServicePlaceChoice}
        onTogglePerServicePlaces={setup.setPerServicePlaceChoicesEnabled}
        launchServiceId={setup.launchServiceId}
        onSelectLaunchService={setup.setLaunchServiceId}
        hasActiveRun={false}
        canStartCoding={canStart}
        onStartValidation={
          onLaunchValidation
            ? () => {
                void handleStartValidation();
              }
            : undefined
        }
        startingValidation={startingValidation}
        skipServiceSelection={skipServiceSelection}
        promptDraft={setup.promptDraft}
        onPromptDraftChange={setup.setPromptDraft}
        onSubmitPrompt={() => {
          void handleSubmitPrompt();
        }}
        onBackToSelection={setup.goToSelection}
        submittingPrompt={submittingPrompt || pingingMachine || setup.starting}
        launchErrorMessages={[setup.error, pingError, launchError].filter(
          (message): message is string => Boolean(message),
        )}
        catalogSource={
          selectedMachine
            ? {
                organizationId,
                projectId,
                machineId: selectedMachine.machineId,
              }
            : null
        }
        promptProvider={setup.selectedProvider}
        promptModel={setup.selectedModel}
        promptReasoningEffort={setup.selectedReasoningEffort}
        promptFastMode={setup.selectedFastMode}
        onPromptProviderChange={setup.selectProvider}
        onPromptModelChange={setup.selectModel}
        onPromptReasoningEffortChange={setup.selectReasoningEffort}
        onPromptFastModeChange={setup.selectFastMode}
        taskData={taskData}
        designCoverage={
          designCoverage.status === "ready" ? designCoverage : null
        }
        machines={machines}
        machineMode={mode}
        selectedMachineId={selectedMachine?.machineId ?? null}
        onSelectMachine={setSelectedMachineId}
        onAddService={modals === null ? null : handleAddService}
      />
    </Stack>
  );
};
