import { FunctionalDialog as Dialog } from "../Modals/FunctionalDialog";
import {
  EntityType,
  type AgentSkillSelection,
  type ServicePlaceChoice,
} from "../../api";
import { formatEntityTypeLabel } from "../Reports/viewer/evidencePipelineTypes";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertTitle,
  Box,
  CircularProgress,
  Checkbox,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import { ModalActions } from "../Modals/ModalActions";
import LanguageIcon from "@mui/icons-material/Language";
import type { SlashFocalEntityState } from "../SmarterTextAreaCard/slashCommands/types";
import { SmarterTextAreaEditor } from "../SmarterTextAreaCard/SmarterTextAreaEditor";
import { RuntimeModelSelector } from "../AgentSession/RuntimeModelSelector";
import { MachinePicker } from "../AgentSession/MachinePicker";
import { useMachineResolution } from "../AgentSession/runtime/coding/useMachineResolution";
import { resolveAgentBridgeRecoveryState } from "../AgentSession/agentBridgeRecoveryState";
import { AgentBridgeRecoveryNotice } from "../AgentSession/AgentBridgeRecoveryNotice";
import {
  DISCUSS_SURFACE_ID,
  writeSurfaceSelection,
  type SurfaceSelection,
} from "../AgentSession/surfaceSelectionMemory";
import { useSurfaceSelection } from "../AgentSession/useSurfaceSelection";
import { ConversationStartRunRequestDtoProviderEnum } from "../../api";
import type { ReasoningEffort } from "../AgentSession/runtime/types";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import type { FileReferenceScope } from "../../data/hooks/useFileReferenceCandidates";
import { usePlatformAdminAccess } from "../../data/hooks/usePlatformAdminAccess";
import { AttachmentChips } from "../AgentSession/AttachmentChips";
import { AttachmentDropZone } from "../AgentSession/AttachmentDropZone";
import { useFileAttachments } from "../AgentSession/runtime/hooks/useFileAttachments";
import { useStagedBrowserTabOpener } from "../AgentSession/runtime/hooks/useStagedBrowserTabOpener";
import { SessionErrorAlert } from "../AgentSession/SessionErrorAlert";
import { NO_CLI_CONNECTION_CODE } from "../AgentSession/classifySessionError";
import type { EntityConversationLaunchError } from "./useEntityConversationLauncher";
import { ServicesWorkIn } from "../AgentSession/ServicesWorkIn";
import { useOpenNameFields } from "../AgentSession/useOpenNameFields";
import { resolveChoice } from "../AgentSession/resolveChoice";
import { ServiceSelector } from "../Selectors/ServiceSelector";
import type {
  EntityConversationProjectAssistantConfig,
  GraphConversationLaunchInput,
} from "./graphConversationLaunchInput";
import { useRole } from "../../hooks/auth/useRole";
import type { GuidableEntity } from "../GuidedWalkthrough/types";
import { useDiscussWalkthrough } from "./useDiscussWalkthrough";
import { EntityIcon } from "../Entity/EntityIcon";
import { useWorkItem } from "../../data/hooks/useWorkItem";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import { MarkdownRenderer } from "../shared/MarkdownRenderer";
import { getInputBorderSx } from "../../contexts/ThemeContext";
import { EntityActionButton } from "../EntityActionButton";
import { TERMS } from "../../i18n/terminology";
import { listDiscussSessionMethods } from "../../agents/coordination/sessionMethodRegistry";
import {
  DiscussModeMenu,
  discussModeLabel,
  isProjectModeChoice,
  type DiscussModeChoice,
} from "./DiscussModeMenu";
import { useProjectModeCatalog } from "../../data/hooks/useProjectModeCatalog";
import { useFocalFeatureIds } from "../../data/hooks/useFocalFeatureIds";
import { ProjectModePlace } from "../../api";

export type DiscussModalSubmitInput = GraphConversationLaunchInput;

export interface FixedServiceScope {
  serviceId: string;
  serviceName: string;
}

const PROJECT_ASSISTANT_DISABLED = {
  enabled: false,
} as const satisfies EntityConversationProjectAssistantConfig;

export interface DiscussModalProps {
  open: boolean;
  ownerKey?: string;
  onClose: () => void;
  /** Resolves true once the launcher confirms the conversation started. */
  onSubmit: (submission: DiscussModalSubmitInput) => Promise<boolean>;
  submitError: EntityConversationLaunchError | null;
  onClearSubmitError: () => void;
  isLoading?: boolean;
  entityTitle?: string;
  organizationId?: string;
  projectId?: string;
  /** Prefer the machine that owns the source run when the modal opens. */
  preferredMachineId?: string | null;
  fixedServiceScope?: FixedServiceScope;
  /**
   * Offer the configured modes beside Start Conversation. Entry points that
   * already decide how the conversation runs leave this off.
   */
  offersModes?: boolean;
  focalEntity: SlashFocalEntityState;
  /** Walkthrough identity of the discussed entity; null when not guidable. */
  walkthroughEntity: GuidableEntity | null;
  fileReferenceScope: FileReferenceScope | null;
  placeholder?: string;
  /**
   * Optional plain-text prompt to seed the editor with on first mount. Useful
   * for demo/onboarding flows that want the modal to appear pre-filled. The
   * value is inserted exactly once; subsequent updates do not replace user
   * edits.
   */
  initialValue?: string;
  /**
   * Message sent automatically ahead of the user's own text. Shown read-only
   * above the editor so the user sees what the conversation will start from.
   */
  contextPreview?: string;
  /**
   * When true, renders the modal inline (no Portal to document.body) and
   * positions it absolutely so it stays within the nearest positioned
   * ancestor. Used by demo/onboarding scenes that embed the modal visual
   * inside a bounded container.
   */
  disablePortal?: boolean;
}

const DEFAULT_PLACEHOLDER =
  "Describe what you'd like the agent to help with...";
const NOOP_CLEAR_SUBMIT_ERROR = () => {};
type DiscussLaunchAction = "quickQuestion" | "startConversation";
const CLEARED_EDITOR = { key: 0, value: "" } as const;
const PENDING_SPINNER_NAME = "Starting conversation";

/** On phones the dialog and footer give up margin so the footer fits one line. */
const PHONE_FOOTER_SX = {
  "& .MuiDialog-paper": {
    m: { xs: 1.5, sm: 4 },
    width: { xs: "calc(100% - 24px)", sm: "calc(100% - 64px)" },
  },
  "& .MuiDialogActions-root": {
    px: { xs: 1.5, sm: 3 },
    gap: { xs: 1, sm: 1.5 },
  },
  "& [data-testid='modal-primary-actions']": { gap: { xs: 0.75, sm: 1 } },
  "& .MuiDialogActions-root .MuiButton-root": { px: { xs: 1, sm: 2 } },
  "& .MuiDialogActions-root [data-testid='discuss-mode-button']": { px: 0.5 },
  "& .MuiDialogActions-root .MuiButton-startIcon": {
    ml: { xs: 0, sm: -0.5 },
    mr: { xs: 0.5, sm: 1 },
  },
} as const;

/**
 * With a mode selected the start button carries its name, so that button gives
 * up width, rather than the footer wrapping, when the name is long.
 */
const NAMED_MODE_FOOTER_SX = {
  "& .MuiDialogActions-root [data-testid='modal-primary-actions']": {
    flex: "1 1 0%",
    minWidth: 0,
    flexWrap: "nowrap",
  },
  "& [data-testid='modal-primary-actions'] [data-testid='discuss-modal-submit']":
    { flexShrink: 1, minWidth: 0 },
} as const;

const DiscussSubmitError: React.FC<{
  error: EntityConversationLaunchError | null;
}> = ({ error }) => {
  if (error === null) return null;

  return (
    <Box data-testid="discuss-modal-submit-error" sx={{ mt: 1 }}>
      {error.code === NO_CLI_CONNECTION_CODE ? (
        <SessionErrorAlert error={error.message} errorCode={error.code} />
      ) : (
        <Alert severity="error">
          <AlertTitle>Something went wrong</AlertTitle>
          {error.message}
        </Alert>
      )}
    </Box>
  );
};

export const DiscussModal: React.FC<DiscussModalProps> = ({
  open,
  ownerKey,
  onClose,
  onSubmit,
  submitError = null,
  onClearSubmitError = NOOP_CLEAR_SUBMIT_ERROR,
  isLoading = false,
  entityTitle,
  organizationId,
  projectId,
  preferredMachineId = null,
  fixedServiceScope,
  offersModes = false,
  focalEntity,
  walkthroughEntity,
  fileReferenceScope,
  placeholder = DEFAULT_PLACEHOLDER,
  initialValue,
  contextPreview,
  disablePortal = false,
}) => {
  const filePicker = useRef<HTMLInputElement>(null);
  const theme = useTheme();
  const { isOrganizationAdmin } = useRole();
  const { isPlatformAdmin } = usePlatformAdminAccess();
  const canConfigureCodexSystemPrompt =
    (isOrganizationAdmin || isPlatformAdmin) &&
    !(
      focalEntity.kind === "entity" &&
      focalEntity.entityType === EntityType.ExternalRecord
    );
  const [selectedSkill, setSelectedSkill] =
    useState<AgentSkillSelection | null>(null);
  const [prompt, setPrompt] = useState(initialValue ?? "");
  const [placesUnavailable, setPlacesUnavailable] = useState(false);
  const { nameOpen, registerOpenNameField } = useOpenNameFields();
  const [disableCodexSystemPrompt, setDisableCodexSystemPrompt] =
    useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [editorReset, setEditorReset] = useState<{
    key: number;
    value: string;
  }>(CLEARED_EDITOR);
  const [pendingAction, setPendingAction] =
    useState<DiscussLaunchAction | null>(null);
  const wasLoading = useRef(isLoading);
  const focalWorkItemId =
    focalEntity.kind === "entity" && focalEntity.entityType === EntityType.Task
      ? focalEntity.entityId
      : undefined;
  const { workItem: focalWorkItem } = useWorkItem(
    organizationId ?? "",
    "task",
    focalWorkItemId ?? "",
    { projectId, enabled: open && !!organizationId && !!focalWorkItemId },
  );
  const workItemTypeKey = focalWorkItem?.type;
  const { workItemTypeSummary } = useWorkItemTypeByKey(
    organizationId,
    projectId,
    workItemTypeKey,
  );
  const discussMethods = useMemo(
    () =>
      offersModes && workItemTypeKey
        ? listDiscussSessionMethods(workItemTypeKey)
        : [],
    [offersModes, workItemTypeKey],
  );
  const { featureIds: focalFeatureIds } = useFocalFeatureIds({
    organizationId: organizationId ?? "",
    projectId: projectId ?? "",
    workItem: offersModes && focalWorkItem ? focalWorkItem : null,
  });
  const projectModeCatalog = useProjectModeCatalog({
    organizationId: organizationId ?? "",
    projectId: projectId ?? "",
    place: ProjectModePlace.Discuss,
    effectiveWorkItemTypeKey:
      offersModes && open ? (workItemTypeKey ?? null) : null,
    focalFeatureIds,
  });
  const [chosenMode, setChosenMode] = useState<DiscussModeChoice>(null);
  // Owners that keep the modal mounted close it through `open`; each fresh
  // opening starts on Conversation.
  useEffect(() => {
    if (!open) {
      setChosenMode(null);
    }
  }, [open]);
  // A built-in mode that does not apply to this subject falls back to
  // Conversation. A chosen Agent Mode stays chosen even if it stops being
  // offered, so the start can report that instead of silently changing mode.
  const selectedMethod =
    typeof chosenMode === "string" && discussMethods.includes(chosenMode)
      ? chosenMode
      : null;
  const selectedProjectMode = isProjectModeChoice(chosenMode)
    ? chosenMode
    : null;
  const selectedMode: DiscussModeChoice = selectedProjectMode ?? selectedMethod;
  const selectedProjectModeUnavailable =
    selectedProjectMode !== null &&
    projectModeCatalog.isReady &&
    !projectModeCatalog.isSelectionEligible(selectedProjectMode.selection);
  const selectedModeLabel = discussModeLabel(selectedMode);
  const startNoun = selectedModeLabel ?? TERMS.Conversation;
  const offersModeMenu =
    discussMethods.length > 0 || projectModeCatalog.catalog.length > 0;

  useEffect(() => {
    if (wasLoading.current && !isLoading) {
      setPendingAction(null);
    }
    wasLoading.current = isLoading;
  }, [isLoading]);

  const {
    machines,
    mode: machineMode,
    selectedMachine,
    setSelectedMachineId,
  } = useMachineResolution(preferredMachineId);
  const selectedMachineId = selectedMachine?.machineId ?? null;
  const [attachmentScope, setAttachmentScope] = useState(0);
  const attachments = useFileAttachments(
    selectedMachineId
      ? { kind: "pre-run", machineId: selectedMachineId }
      : null,
    String(attachmentScope),
    !isLoading,
  );
  const stagedBrowser = useStagedBrowserTabOpener(
    selectedMachineId,
    projectId ?? null,
    String(attachmentScope),
  );
  const recoveryState = useMemo(
    () =>
      resolveAgentBridgeRecoveryState({
        type: "inventory",
        isLoading: false,
        machines,
        selectedMachineId,
      }),
    [machines, selectedMachineId],
  );
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(
    null,
  );
  const [placeChoice, setPlaceChoice] = useState<ServicePlaceChoice | null>(
    null,
  );
  const placeServiceId = fixedServiceScope?.serviceId ?? selectedServiceId;
  useEffect(() => {
    setPlaceChoice(null);
  }, [placeServiceId, selectedMachineId]);
  const catalogSource = useMemo(
    () =>
      organizationId && projectId && selectedMachineId
        ? { organizationId, projectId, machineId: selectedMachineId }
        : null,
    [organizationId, projectId, selectedMachineId],
  );
  const { selection, updateSelection: patchSelection } = useSurfaceSelection({
    surfaceId: DISCUSS_SURFACE_ID,
    catalogSource,
    resetKey: null,
  });

  const updateSelection = useCallback(
    (patch: (prev: SurfaceSelection) => SurfaceSelection) => {
      patchSelection((prev) => {
        const next = patch(prev);
        writeSurfaceSelection(DISCUSS_SURFACE_ID, next);
        return next;
      });
    },
    [patchSelection],
  );

  const handleProviderChange = useCallback(
    (provider: ConversationStartRunRequestDtoProviderEnum) => {
      updateSelection((prev) => ({ ...prev, provider }));
    },
    [updateSelection],
  );

  const handleModelChange = useCallback(
    (model: string) => {
      updateSelection((prev) => ({ ...prev, model }));
    },
    [updateSelection],
  );

  const handleReasoningEffortChange = useCallback(
    (reasoningEffort: ReasoningEffort | null) => {
      updateSelection((prev) => ({ ...prev, reasoningEffort }));
    },
    [updateSelection],
  );

  const handleFastModeChange = useCallback(
    (fastMode: boolean) => {
      updateSelection((prev) => ({ ...prev, fastMode }));
    },
    [updateSelection],
  );

  const fillPrompt = useCallback((text: string) => {
    setPrompt(text);
    setValidationError(null);
    setEditorReset((prev) => ({ key: prev.key + 1, value: text }));
  }, []);
  const walkthrough = useDiscussWalkthrough({
    open,
    entity: walkthroughEntity,
    prompt,
    fillPrompt,
    selectedModeLabel,
  });
  const { reportStartConversationOutcome } = walkthrough;

  const canSubmitPrompt = !!contextPreview || prompt.trim().length > 0;

  const handleSubmit = useCallback(
    async (
      projectAssistant?: EntityConversationProjectAssistantConfig,
      initiatingAction?: DiscussLaunchAction,
    ) => {
      if (selectedProjectModeUnavailable) {
        setValidationError(
          `${selectedProjectMode.name} is no longer available for this item. Choose another mode.`,
        );
        return;
      }
      // The hint under the editor already says why nothing starts.
      if (nameOpen) {
        return;
      }
      if (placesUnavailable) {
        setValidationError(
          "Where the Service works could not be loaded. Pick another machine or Service, or remove the Service, to start.",
        );
        return;
      }
      const trimmed = prompt.trim();
      if (!canSubmitPrompt) {
        setValidationError("Please enter a prompt to start the conversation.");
        return;
      }
      if (!selectedMachineId) {
        setValidationError(
          machines.length === 0
            ? "No CLI machine is paired. Connect or pair a CLI machine to start the conversation."
            : machineMode === "zero"
              ? "No paired CLI machine is ready for local execution. Review the machine state below."
              : "Please select a CLI machine to start the conversation.",
        );
        return;
      }
      if (!selection) {
        setValidationError(
          "Wait for the machine's model choices to load, then pick a model.",
        );
        return;
      }
      if (attachments.blocked) {
        setValidationError(
          "Wait for uploads to finish and remove failed files before submitting.",
        );
        return;
      }
      setValidationError(null);
      onClearSubmitError();
      setPendingAction(initiatingAction ?? null);
      const supportsFast = supportsFastMode(
        selection.provider,
        selection.model,
      );
      const effectiveServiceId =
        fixedServiceScope?.serviceId ?? selectedServiceId;
      const submittedAttachments = attachments.references;
      const submittedBrowserTab = stagedBrowser.stagedBrowserTab;
      const launched = await onSubmit({
        prompt: contextPreview
          ? [contextPreview, trimmed].filter(Boolean).join("\n\n")
          : trimmed,
        attachments: submittedAttachments,
        stagedBrowserTab: submittedBrowserTab,
        ...(selectedSkill ? { skillSelection: selectedSkill } : {}),
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
        machineId: selectedMachineId,
        ...(supportsFast ? { fastMode: selection.fastMode ?? false } : {}),
        ...(effectiveServiceId === null
          ? {}
          : {
              serviceId: effectiveServiceId,
              servicePlaceChoices: [
                resolveChoice(effectiveServiceId, placeChoice),
              ],
            }),
        ...(projectAssistant === undefined ? {} : { projectAssistant }),
        ...(selectedMethod === null ? {} : { sessionMethod: selectedMethod }),
        ...(selectedProjectMode === null
          ? {}
          : { projectModeSelection: selectedProjectMode.selection }),
        ...(canConfigureCodexSystemPrompt &&
        selection.provider === ConversationStartRunRequestDtoProviderEnum.Codex
          ? { disableCodexSystemPrompt }
          : {}),
      });
      if (launched) {
        attachments.clearSubmitted(submittedAttachments);
        stagedBrowser.clearSubmitted(submittedBrowserTab);
        // The next Discuss opens on Conversation; a failed start keeps the mode.
        setChosenMode(null);
      }
      // Quick Question disables the Project Assistant bootstrap; only
      // Start Conversation, in any mode, completes the walkthrough.
      if (projectAssistant === undefined) {
        reportStartConversationOutcome(launched);
      }
    },
    [
      attachments,
      stagedBrowser,
      machineMode,
      reportStartConversationOutcome,
      selectedSkill,
      machines.length,
      canConfigureCodexSystemPrompt,
      disableCodexSystemPrompt,
      fixedServiceScope?.serviceId,
      canSubmitPrompt,
      contextPreview,
      onClearSubmitError,
      onSubmit,
      prompt,
      selectedMachineId,
      selection,
      selectedServiceId,
      placeChoice,
      placesUnavailable,
      nameOpen,
      selectedMethod,
      selectedProjectMode,
      selectedProjectModeUnavailable,
    ],
  );

  const handleClose = useCallback(() => {
    if (isLoading) return;
    setPrompt("");
    setValidationError(null);
    setEditorReset((prev) => ({ key: prev.key + 1, value: "" }));
    setAttachmentScope((prev) => prev + 1);
    setPendingAction(null);
    setChosenMode(null);
    onClearSubmitError();
    onClose();
  }, [isLoading, onClearSubmitError, onClose]);

  const handleChange = useCallback(
    (value: string) => {
      setPrompt(value);
      if (validationError) setValidationError(null);
    },
    [validationError],
  );

  const skillServiceId = fixedServiceScope?.serviceId ?? selectedServiceId;
  useEffect(() => {
    setSelectedSkill(null);
  }, [
    organizationId,
    projectId,
    selectedMachineId,
    skillServiceId,
    selection?.provider,
  ]);

  const editorContext =
    organizationId && projectId
      ? { organizationId, projectId, conversationId: null }
      : null;

  const promptHint = nameOpen
    ? "Accept or cancel the new branch name to start."
    : (validationError ?? "Press Cmd+Enter to submit.");
  const showsValidationError = !nameOpen && validationError !== null;

  const entityTypeLabel =
    workItemTypeSummary?.definition.name ??
    (focalEntity.kind === "entity" && !focalWorkItemId
      ? formatEntityTypeLabel(focalEntity.entityType)
      : undefined);
  const workTitle = entityTitle
    ? `Discuss ${entityTypeLabel ? `${entityTypeLabel}: ` : ""}${entityTitle}`
    : "Discuss";

  const launchDisabled =
    isLoading ||
    !canSubmitPrompt ||
    !selectedMachineId ||
    !selection ||
    attachments.blocked ||
    placesUnavailable ||
    nameOpen;
  const quickQuestionPending = pendingAction === "quickQuestion" && isLoading;
  const startPending = pendingAction === "startConversation" && isLoading;

  return (
    <Dialog
      workTitle={workTitle}
      ownerKey={
        ownerKey ??
        (focalEntity.kind === "entity"
          ? `discuss:${focalEntity.entityType}:${focalEntity.entityId}`
          : undefined)
      }
      open={open}
      onClose={handleClose}
      maxWidth="md"
      fullWidth
      data-testid="discuss-modal"
      onKeyDown={(e) => e.stopPropagation()}
      disablePortal={disablePortal}
      sx={[
        PHONE_FOOTER_SX,
        selectedMode === null ? {} : NAMED_MODE_FOOTER_SX,
        disablePortal
          ? {
              position: "absolute",
              "& .MuiBackdrop-root": { position: "absolute" },
            }
          : {},
      ]}
    >
      <DialogTitle>
        Discuss
        {entityTitle && (
          <Box
            sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}
          >
            {focalEntity.kind === "entity" &&
            (!focalWorkItemId || workItemTypeKey) ? (
              <EntityIcon
                entityType={focalEntity.entityType}
                workItemIcon={
                  focalWorkItemId && workItemTypeKey
                    ? {
                        typeKey: workItemTypeKey,
                        definition: workItemTypeSummary?.definition,
                        effectiveSource: workItemTypeSummary?.effectiveSource,
                      }
                    : undefined
                }
                size={20}
                aria-hidden="true"
                data-testid="discuss-modal-entity-icon"
              />
            ) : null}
            <Typography variant="body2" color="text.secondary" noWrap>
              {entityTitle}
            </Typography>
          </Box>
        )}
      </DialogTitle>
      <DialogContent>
        <AttachmentDropZone
          testId="discuss-modal-attachment-drop-zone"
          scopeKey={selectedMachineId ?? ""}
          attachments={attachments}
        >
          {attachments.rejection ? (
            <Alert severity="error" data-testid="run-attachment-rejection">
              {attachments.rejection}
            </Alert>
          ) : null}
          <AttachmentChips attachments={attachments} />
          {contextPreview ? (
            <Box
              data-testid="discuss-modal-context-preview"
              sx={{
                mt: 1,
                p: 1.5,
                borderRadius: 1,
                border: `1px solid ${theme.palette.divider}`,
                backgroundColor: theme.palette.action.hover,
              }}
            >
              <Typography
                variant="caption"
                sx={{
                  display: "block",
                  mb: 0.5,
                  fontWeight: 600,
                  color: "cadetblue",
                }}
              >
                About
              </Typography>
              <MarkdownRenderer
                mentionMode="minimal"
                sx={{ fontSize: "0.875rem" }}
              >
                {contextPreview}
              </MarkdownRenderer>
            </Box>
          ) : null}
          <Box ref={walkthrough.editorTargetRef}>
            <SmarterTextAreaEditor
              context={editorContext}
              initialValue={initialValue}
              onChange={handleChange}
              fileReferenceScope={fileReferenceScope}
              focalEntity={focalEntity}
              agentContext={
                organizationId &&
                projectId &&
                selectedMachineId &&
                selection?.provider === "codex"
                  ? {
                      organizationId,
                      projectId,
                      machineId: selectedMachineId,
                      provider: "codex",
                      catalogContext: skillServiceId
                        ? {
                            policy: "service_workspace",
                            serviceId: skillServiceId,
                          }
                        : { policy: "non_repository" },
                      selectedSkill,
                      onSkillSelected: setSelectedSkill,
                    }
                  : null
              }
              editable={!isLoading}
              submitDisabled={isLoading}
              onSubmit={() => void handleSubmit()}
              reset={editorReset}
              presentation={{
                containerSx: {
                  mt: 1,
                  position: "relative",
                  border: `1px solid ${
                    validationError
                      ? theme.palette.error.main
                      : theme.palette.divider
                  }`,
                  borderRadius: 1,
                  "&:focus-within": {
                    borderColor: validationError
                      ? theme.palette.error.main
                      : theme.palette.primary.main,
                    borderWidth: 2,
                    margin: "-1px",
                    marginTop: "7px",
                  },
                  ...getInputBorderSx(theme, {
                    disabled: isLoading,
                    error: Boolean(validationError),
                  }),
                },
                containerTestId: "discuss-modal-prompt",
                autoFocus: true,
                contentEditableTestId: "discuss-modal-input",
                contentEditableStyle: {
                  outline: "none",
                  padding: "16px",
                  minHeight: "140px",
                  maxHeight: "336px",
                  overflowY: "auto",
                  fontSize: "1rem",
                  lineHeight: 1.5,
                },
                contentEditableAriaLabel: "What would you like to discuss?",
                contentEditableAriaPlaceholder: placeholder,
                placeholder,
                placeholderStyle: {
                  color: theme.palette.text.secondary,
                },
              }}
            />
          </Box>
        </AttachmentDropZone>
        <Box
          ref={walkthrough.guidanceContainerRef}
          data-testid="discuss-walkthrough-guidance"
        />
        <Typography
          variant="caption"
          color={showsValidationError ? "error.main" : "text.secondary"}
          sx={{ mt: 0.5, display: "block", px: 1.5 }}
        >
          {promptHint}
        </Typography>
        <DiscussSubmitError error={submitError} />
        {machines.length === 0 ? (
          <AgentBridgeRecoveryNotice
            state={recoveryState}
            presentation="inline"
            testId="discuss-machine-unavailable"
          />
        ) : null}
        <Box
          sx={{
            display: "flex",
            alignItems: "flex-start",
            gap: 2,
            flexWrap: "wrap",
          }}
        >
          <Box
            data-testid="discuss-model-selector-container"
            sx={{ width: "100%", flexBasis: "100%", flexShrink: 0 }}
          >
            <RuntimeModelSelector
              testIdPrefix="discuss"
              catalogSource={catalogSource}
              provider={selection?.provider ?? null}
              model={selection?.model ?? null}
              reasoningEffort={selection?.reasoningEffort ?? null}
              fastMode={selection?.fastMode ?? false}
              onProviderChange={handleProviderChange}
              onModelChange={handleModelChange}
              onReasoningEffortChange={handleReasoningEffortChange}
              onFastModeChange={handleFastModeChange}
              rowEnd={
                machines.length > 0 ? (
                  <MachinePicker
                    machines={machines}
                    selectedMachineId={selectedMachineId}
                    onSelect={setSelectedMachineId}
                    disabled={
                      isLoading ||
                      (machineMode === "one" && selectedMachineId !== null)
                    }
                    mobileMode="editor"
                  />
                ) : undefined
              }
            />
          </Box>
          {canConfigureCodexSystemPrompt &&
          selection?.provider ===
            ConversationStartRunRequestDtoProviderEnum.Codex ? (
            <FormControlLabel
              control={
                <Checkbox
                  checked={disableCodexSystemPrompt}
                  onChange={(event) =>
                    setDisableCodexSystemPrompt(event.target.checked)
                  }
                  disabled={isLoading}
                  inputProps={{
                    "aria-label": "Disable Codex system prompt",
                  }}
                  data-testid="discuss-disable-codex-system-prompt"
                />
              }
              label="Disable Codex system prompt"
              sx={{ width: "100%", flexBasis: "100%" }}
            />
          ) : null}
          {fixedServiceScope && organizationId && projectId ? (
            <Box
              sx={{ width: 220, maxWidth: "100%", flexShrink: 0 }}
              data-testid="discuss-fixed-service"
            >
              <ServiceSelector
                organizationId={organizationId}
                projectId={projectId}
                value={fixedServiceScope.serviceId}
                onChange={() => undefined}
                placeholder={fixedServiceScope.serviceName}
                disabled
              />
            </Box>
          ) : organizationId && projectId ? (
            <Box
              sx={{ width: 220, maxWidth: "100%", flexShrink: 0 }}
              data-testid="discuss-service-selector"
            >
              <ServiceSelector
                organizationId={organizationId}
                projectId={projectId}
                value={selectedServiceId}
                onChange={setSelectedServiceId}
                placeholder="None"
                disabled={isLoading}
              />
            </Box>
          ) : null}
          {placeServiceId &&
          selectedMachineId &&
          organizationId &&
          projectId ? (
            <Box
              // Wide enough for the field and its New worktree button.
              sx={{ flex: "1 1 430px", minWidth: 0 }}
              data-testid="discuss-work-in"
            >
              <ServicesWorkIn
                organizationId={organizationId}
                projectId={projectId}
                machineId={selectedMachineId}
                services={[{ serviceId: placeServiceId }]}
                choices={placeChoice ? { [placeServiceId]: placeChoice } : {}}
                disabled={isLoading}
                workItemName={focalWorkItem?.name ?? null}
                registerOpenNameField={registerOpenNameField}
                onChange={setPlaceChoice}
                onUnavailableChange={setPlacesUnavailable}
              />
            </Box>
          ) : null}
        </Box>
      </DialogContent>
      {stagedBrowser.failure ? (
        <Typography
          variant="caption"
          color="error.main"
          role="alert"
          data-testid="discuss-open-browser-error"
          sx={{ px: { xs: 2, sm: 3 }, pt: 1 }}
        >
          {stagedBrowser.failure.reason}
        </Typography>
      ) : null}
      <ModalActions
        disableSpacing
        contextualActions={
          <Box
            data-testid="discuss-launch-tools"
            sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}
          >
            <input
              ref={filePicker}
              type="file"
              multiple
              hidden
              data-testid="discuss-attachment-picker"
              onChange={(event) => {
                attachments.drop(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
            />
            <Tooltip title="Attach files">
              <span>
                <IconButton
                  aria-label="Attach files"
                  data-testid="discuss-attach-files"
                  disabled={isLoading || !attachments.canDrop}
                  onClick={() => filePicker.current?.click()}
                  sx={{
                    width: 44,
                    height: 44,
                    border: 1,
                    borderColor: "divider",
                  }}
                >
                  <AttachFileIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip
              title={
                stagedBrowser.blockedReason ??
                (stagedBrowser.stagedBrowserTab
                  ? "Browser tab opened. The new session takes it over."
                  : "Open browser")
              }
            >
              <span>
                <IconButton
                  aria-label="Open browser"
                  data-testid="discuss-open-browser"
                  onClick={() => void stagedBrowser.open()}
                  disabled={
                    isLoading ||
                    stagedBrowser.opening ||
                    stagedBrowser.blockedReason !== null ||
                    stagedBrowser.localCli.status !== "local"
                  }
                  color={stagedBrowser.stagedBrowserTab ? "primary" : "default"}
                  sx={{
                    width: 44,
                    height: 44,
                    border: 1,
                    borderColor: "divider",
                  }}
                >
                  {stagedBrowser.opening ? (
                    <CircularProgress size={18} aria-label="Opening browser" />
                  ) : (
                    <LanguageIcon fontSize="small" />
                  )}
                </IconButton>
              </span>
            </Tooltip>
          </Box>
        }
      >
        {selectedMode === null ? (
          <EntityActionButton
            variant="outlined"
            verb="quick"
            noun={TERMS.Question}
            loading={quickQuestionPending}
            loadingSpinnerName={PENDING_SPINNER_NAME}
            onClick={() =>
              void handleSubmit(PROJECT_ASSISTANT_DISABLED, "quickQuestion")
            }
            disabled={launchDisabled}
            data-testid="discuss-modal-ask"
            aria-label={
              quickQuestionPending
                ? `Quick ${TERMS.Question}, starting conversation`
                : undefined
            }
            aria-busy={quickQuestionPending}
          />
        ) : null}
        <EntityActionButton
          variant="contained"
          verb="start"
          noun={startNoun}
          keepNoun={selectedMode !== null}
          entityType="conversation"
          startIcon={null}
          loading={startPending}
          loadingSpinnerName={PENDING_SPINNER_NAME}
          ref={walkthrough.startTargetRef}
          onClick={() => void handleSubmit(undefined, "startConversation")}
          disabled={launchDisabled}
          data-testid="discuss-modal-submit"
          aria-label={
            startPending
              ? `Start ${startNoun}, starting conversation`
              : undefined
          }
          aria-busy={startPending}
          // The mode menu beside it carries the conversation icon, which
          // keeps the phone footer on one line.
          sx={
            offersModeMenu
              ? { "& .MuiButton-startIcon": { display: "none" } }
              : undefined
          }
        />
        {offersModeMenu ? (
          <DiscussModeMenu
            methods={discussMethods}
            projectModes={projectModeCatalog.catalog}
            selected={selectedMode}
            onSelect={(choice) => {
              setChosenMode(choice);
              setValidationError(null);
            }}
            disabled={isLoading}
          />
        ) : null}
      </ModalActions>
    </Dialog>
  );
};
