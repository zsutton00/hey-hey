import { HtmlCssSectionEditor } from "../WorkItem/HtmlCssSectionEditor";
import { StructuredMockupSectionEditor } from "../WorkItem/StructuredMockupSectionEditor";
import { ImageSectionRenderer } from "../shared/ImageSectionRenderer";
import { isImageSectionDefinition } from "../shared/imageSection";
import { ModeSettingsSectionRenderer } from "../shared/ModeSettingsSectionRenderer";
import { MODE_SETTINGS_SCHEMA_REF } from "../shared/modeFilesSection";
import {
  EvalCaseInputsSection,
  EVAL_CASE_INPUTS_SCHEMA_REF,
} from "../shared/EvalCaseInputsSection";
import { TestRequirementCitationsSection } from "../shared/TestRequirementCitationsSection";
import { TEST_REQUIREMENT_CITATIONS_SCHEMA_REF } from "../../utils/testItem";
import { ResolutionTextEditor } from "./ResolutionTextEditor";
import EditOutlined from "@mui/icons-material/EditOutlined";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import { useState } from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  MenuItem,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { FunctionalDialog as Dialog } from "../Modals/FunctionalDialog";
import type {
  WorkItemTypeSectionDefinition,
  ProposalAgentFixRequest,
  ProposalItemMergeItem,
  ProposalResponseDto,
  ProposalReconciliationState,
} from "../../api";
import {
  SingleRequirementEditor,
  type FeatureRequirementsEditorContext,
} from "../WorkItem/FeatureRequirementsSectionEditor";
import { StructuredRequirementsView } from "../shared/StructuredRequirementsView";
import { useWorkItemTypeDefinitions } from "../../data/hooks/useWorkItemTypes";
import {
  getWorkItemStatusChoices,
  getWorkItemStatusLabel,
} from "../../utils/workItemStatusVocabulary";
import { ReconciliationValue } from "./ReconciliationValue";
import {
  reconciliationFieldLabel,
  type ReconciliationPresentation,
} from "./reconciliationPresentation";
import { projectThreeWayReview } from "./threeWayProjection";
import {
  chosenValue,
  records,
  resolutionKey,
  type ItemResolution,
  type ResolutionChoice,
  type ResolutionChoices,
  type ResolutionItem,
} from "./scopedResolution";
import { AgentFixConfirmDialog } from "./AgentFixConfirmDialog";
import { ItemMergeWatcher, type ItemMergeOutcome } from "./ItemMergeWatcher";

const MERGE_GUIDANCE =
  "Select either the current version or the proposal version if one is completely correct. To merge them, either edit yourself or ask an agent.";

/** One Ask agent request for an item, kept only while this editor is open. */
interface ItemAgentMerge {
  request: ProposalAgentFixRequest;
  /** The message whose merge is in the Merged card; a later one replaces it. */
  appliedMessageId?: string;
  failure?: string;
}

type ItemKind = "change" | "addition" | "removal";

const kindOf = (item: ResolutionItem): ItemKind =>
  item.current === undefined
    ? "addition"
    : item.proposed === undefined
      ? "removal"
      : "change";

const CHOICE_LABELS: Record<
  ItemKind,
  Record<"current" | "proposal", string>
> = {
  change: { current: "Use current", proposal: "Use proposal" },
  addition: { current: "Leave it out", proposal: "Add it" },
  removal: { current: "Keep it", proposal: "Remove it" },
};

function sectionEditor(section: WorkItemTypeSectionDefinition | undefined) {
  if (!section) {
    return undefined;
  }
  if (section.kind === "html/css" || section.kind === "structured-mockup") {
    return section.kind;
  }
  if (isImageSectionDefinition(section)) {
    return "image";
  }
  switch (section.schemaRef) {
    case MODE_SETTINGS_SCHEMA_REF:
      return "mode-settings";
    case EVAL_CASE_INPUTS_SCHEMA_REF:
      return "eval-inputs";
    case TEST_REQUIREMENT_CITATIONS_SCHEMA_REF:
      return "test-citations";
    default:
      return section.kind === "json" && !section.schemaRef ? "json" : undefined;
  }
}

function editableValue(
  item: ResolutionItem,
  resolution: ItemResolution | undefined,
  section: WorkItemTypeSectionDefinition | undefined,
): { value: unknown } | null {
  const chosen = chosenValue(item, resolution);
  const start =
    chosen === undefined
      ? item.proposed === undefined
        ? item.current
        : item.proposed
      : chosen;
  if (item.requirementId) {
    return start ? { value: start } : null;
  }

  if (sectionEditor(section)) {
    return { value: start };
  }

  return typeof start === "string" && (!section || section.kind === "markdown")
    ? { value: start }
    : null;
}

export function ScopedResolutionEditor({
  proposal,
  state,
  items,
  choices,
  onChoicesChange,
  onShowConversation,
  context,
  disabled,
}: {
  proposal: ProposalResponseDto;
  state: ProposalReconciliationState;
  items: readonly ResolutionItem[];
  choices: ResolutionChoices;
  onChoicesChange: (choices: ResolutionChoices) => void;
  onShowConversation: (request: ProposalAgentFixRequest) => void;
  context: FeatureRequirementsEditorContext;
  disabled: boolean;
}) {
  const projection = projectThreeWayReview(proposal, state);
  const registry = useWorkItemTypeDefinitions(proposal.organizationId, {
    projectId: proposal.projectId,
  });
  const definition = registry.workItemTypes.find(
    (item) => item.definition.key === projection.live?.type,
  )?.definition;
  const presentation: ReconciliationPresentation =
    proposal.targetEntityType === "DESIGN_DOC"
      ? { kind: "design-doc" }
      : { kind: "work-item", definition };
  const [editing, setEditing] = useState<{
    item: ResolutionItem;
    value: unknown;
    sectionDraft?: string;
  } | null>(null);
  const [asking, setAsking] = useState<ResolutionItem | null>(null);
  const [agentMerges, setAgentMerges] = useState<
    Readonly<Record<string, ItemAgentMerge>>
  >({});

  const labelOf = (item: ResolutionItem) =>
    item.requirementId
      ? "Requirement"
      : reconciliationFieldLabel(item.path, presentation);

  const choose = (item: ResolutionItem, choice: ResolutionChoice) => {
    const key = resolutionKey(item);
    onChoicesChange({ ...choices, [key]: { ...choices[key], choice } });
  };

  const setMerged = (item: ResolutionItem, value: unknown) =>
    onChoicesChange({
      ...choices,
      [resolutionKey(item)]: { choice: "merged", merged: { value } },
    });

  const saveHandEdit = (item: ResolutionItem, value: unknown) => {
    // A hand edit wins: drop any agent still working on this item so it cannot overwrite it.
    const key = resolutionKey(item);
    setAgentMerges((current) => {
      const { [key]: _dropped, ...rest } = current;
      return rest;
    });
    setMerged(item, value);
  };

  const receiveAgentMerge = (
    item: ResolutionItem,
    outcome: ItemMergeOutcome,
  ) => {
    const key = resolutionKey(item);
    if (outcome.kind === "failed") {
      setAgentMerges((current) =>
        current[key]
          ? { ...current, [key]: { ...current[key], failure: outcome.message } }
          : current,
      );
      return;
    }

    setAgentMerges((current) =>
      current[key]
        ? {
            ...current,
            [key]: {
              request: current[key].request,
              appliedMessageId: outcome.messageId,
            },
          }
        : current,
    );
    setMerged(item, outcome.value);
  };

  const display = (item: ResolutionItem, value: unknown) => {
    if (item.path === "status" && typeof value === "string") {
      return (
        <Typography>{getWorkItemStatusLabel(value, definition)}</Typography>
      );
    }
    if (item.requirementId && value) {
      return (
        <StructuredRequirementsView
          requirements={records({ records: [value] }) ?? []}
        />
      );
    }

    return (
      <ReconciliationValue
        value={value}
        original={undefined}
        branch={false}
        section={definition?.sections.find(
          (section) => item.path === `sections.${section.key}`,
        )}
        typeKey={definition?.key}
        mentionConfig={editorContext}
      />
    );
  };

  const sectionFor = (item: ResolutionItem) =>
    definition?.sections.find(
      (section) => item.path === `sections.${section.key}`,
    );
  const editingSection = editing && sectionFor(editing.item);
  const setSectionDraft = (sectionDraft: string) =>
    setEditing((previous) => previous && { ...previous, sectionDraft });
  const editorContext = {
    organizationId: proposal.organizationId,
    projectId: proposal.projectId,
  };
  const sectionDraft = editing?.sectionDraft ?? "";
  let jsonError: string | undefined;
  if (editingSection && sectionEditor(editingSection) === "json") {
    try {
      JSON.parse(sectionDraft);
    } catch (error) {
      jsonError = error instanceof Error ? error.message : "Invalid JSON";
    }
  }
  const sectionProps = { disabled, onChange: setSectionDraft };
  const renderSectionEditor = (section: WorkItemTypeSectionDefinition) => {
    switch (sectionEditor(section)) {
      case "json":
        return (
          <TextField
            label="Merged JSON"
            multiline
            fullWidth
            disabled={disabled}
            value={sectionDraft}
            error={Boolean(jsonError)}
            helperText={jsonError}
            onChange={(event) => setSectionDraft(event.target.value)}
            data-testid="resolution-json-editor"
          />
        );
      case "html/css":
        return (
          <HtmlCssSectionEditor
            {...sectionProps}
            {...editorContext}
            definition={section}
            value={sectionDraft}
          />
        );
      case "structured-mockup":
        return (
          <StructuredMockupSectionEditor
            {...sectionProps}
            {...editorContext}
            definition={section}
            value={sectionDraft}
          />
        );
      case "image":
        return (
          <ImageSectionRenderer
            {...sectionProps}
            content={sectionDraft}
            label={section.label}
          />
        );
      case "mode-settings":
        return (
          <ModeSettingsSectionRenderer
            {...sectionProps}
            {...editorContext}
            content={sectionDraft}
          />
        );
      case "eval-inputs":
        return (
          <EvalCaseInputsSection
            {...sectionProps}
            content={sectionDraft}
            mentionConfig={editorContext}
          />
        );
      case "test-citations":
        return (
          <TestRequirementCitationsSection
            {...sectionProps}
            {...editorContext}
            content={sectionDraft}
          />
        );
    }
  };

  const statusChoices =
    editing?.item.path === "status" && definition
      ? getWorkItemStatusChoices(definition)
      : [];
  const editedRecord =
    editing?.item.requirementId && editing.value
      ? records({ records: [editing.value] })?.[0]
      : undefined;

  return (
    <Stack spacing={2}>
      {items.map((item) => {
        const key = resolutionKey(item);
        const resolution = choices[key];
        const agent = agentMerges[key];
        const label = labelOf(item);
        const kind = kindOf(item);
        const editor = sectionEditor(sectionFor(item));
        const editable = editableValue(item, resolution, sectionFor(item));
        const versions: {
          choice: ResolutionChoice;
          heading: string;
          radioLabel: string;
          value: unknown;
          empty: string;
        }[] = [
          {
            choice: "current",
            heading: "Current",
            radioLabel: CHOICE_LABELS[kind].current,
            value: item.current,
            empty: "Not in the current version.",
          },
          {
            choice: "proposal",
            heading: "Proposal",
            radioLabel: CHOICE_LABELS[kind].proposal,
            value: item.proposed,
            empty: "Not in the proposal.",
          },
          ...(resolution?.merged
            ? [
                {
                  choice: "merged" as const,
                  heading: "Merged",
                  radioLabel: "Use merged",
                  value: resolution.merged.value,
                  empty: "The merge leaves this out.",
                },
              ]
            : []),
        ];

        return (
          <Box
            key={key}
            component="fieldset"
            data-testid="resolution-item"
            data-resolution-path={item.path}
            sx={{
              border: 1,
              borderColor: "divider",
              borderRadius: 1,
              m: 0,
              p: 2,
              minWidth: 0,
            }}
          >
            <Typography component="legend" variant="subtitle2" sx={{ px: 0.5 }}>
              {label}
            </Typography>
            <RadioGroup
              name={`resolution-${key}`}
              value={resolution?.choice ?? "proposal"}
              onChange={(_event, value) =>
                choose(item, value as ResolutionChoice)
              }
              sx={{
                display: "grid",
                gridTemplateColumns:
                  "repeat(auto-fit, minmax(min(100%, 320px), 1fr))",
                gap: 2,
              }}
            >
              {versions.map((version) => {
                const selected =
                  (resolution?.choice ?? "proposal") === version.choice;
                return (
                  <Stack
                    key={version.choice}
                    data-testid="resolution-version"
                    data-version={version.choice}
                    data-selected={selected}
                    sx={{
                      border: selected ? 2 : 1,
                      borderColor: selected ? "primary.main" : "divider",
                      borderRadius: 1,
                      // Keep content aligned when the outline thickens.
                      p: selected ? "11px" : "12px",
                      minWidth: 0,
                      justifyContent: "space-between",
                    }}
                  >
                    <Stack spacing={1} sx={{ minWidth: 0, overflow: "auto" }}>
                      <Typography variant="overline" component="h4">
                        {version.heading}
                      </Typography>
                      {version.value === undefined ? (
                        <Typography variant="body2" color="text.secondary">
                          {version.empty}
                        </Typography>
                      ) : (
                        display(item, version.value)
                      )}
                    </Stack>
                    <FormControlLabel
                      value={version.choice}
                      disabled={disabled}
                      control={<Radio />}
                      label={version.radioLabel}
                      sx={{ mt: 1, mb: 0 }}
                    />
                  </Stack>
                );
              })}
            </RadioGroup>
            <Divider sx={{ my: 2 }} />
            <Stack spacing={1}>
              <Typography variant="body2">{MERGE_GUIDANCE}</Typography>
              <Stack
                direction="row"
                spacing={1}
                useFlexGap
                sx={{ flexWrap: "wrap", alignItems: "center" }}
              >
                <Button
                  variant="outlined"
                  startIcon={<EditOutlined />}
                  data-testid="resolution-edit"
                  disabled={disabled || !editable}
                  aria-describedby={
                    editable ? undefined : `resolution-edit-reason-${key}`
                  }
                  onClick={() =>
                    editable &&
                    setEditing({
                      item,
                      value: structuredClone(editable.value),
                      sectionDraft:
                        editor && !item.requirementId
                          ? typeof editable.value === "string"
                            ? editable.value
                            : (JSON.stringify(editable.value) ?? "")
                          : undefined,
                    })
                  }
                >
                  Edit
                </Button>
                <Button
                  variant="outlined"
                  startIcon={<SmartToyOutlined />}
                  data-testid="resolution-ask-agent"
                  disabled={disabled || (!!agent && !agent.failure)}
                  onClick={() => setAsking(item)}
                >
                  Ask agent
                </Button>
                {!editable ? (
                  <Typography
                    id={`resolution-edit-reason-${key}`}
                    variant="body2"
                    color="text.secondary"
                  >
                    This content can’t be edited here. Choose a version or ask
                    an agent.
                  </Typography>
                ) : null}
              </Stack>
              {agent ? (
                <ItemAgentStatus
                  agent={agent}
                  disabled={disabled}
                  onShowConversation={() => onShowConversation(agent.request)}
                  onRetry={() => setAsking(item)}
                />
              ) : null}
            </Stack>
            {agent && !agent.failure ? (
              <ItemMergeWatcher
                request={agent.request}
                item={item}
                definition={definition}
                appliedMessageId={agent.appliedMessageId}
                onOutcome={(outcome) => receiveAgentMerge(item, outcome)}
              />
            ) : null}
          </Box>
        );
      })}
      {asking ? (
        <AgentFixConfirmDialog
          proposal={proposal}
          item={mergeItemFor(asking, labelOf(asking))}
          onClose={() => setAsking(null)}
          onStarted={(request) => {
            setAgentMerges((current) => ({
              ...current,
              [resolutionKey(asking)]: { request },
            }));
            onShowConversation(request);
          }}
        />
      ) : null}
      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>
          {editing?.item.requirementId ? "Edit requirement" : "Edit content"}
        </DialogTitle>
        <DialogContent>
          {editedRecord ? (
            <SingleRequirementEditor
              record={editedRecord}
              context={context}
              disabled={disabled}
              onChange={(value) =>
                setEditing((previous) => previous && { ...previous, value })
              }
            />
          ) : editing?.item.path === "status" && definition ? (
            <TextField
              select
              fullWidth
              label="Status"
              disabled={disabled}
              value={
                statusChoices.includes(String(editing.value))
                  ? String(editing.value)
                  : ""
              }
              onChange={(event) =>
                setEditing(
                  (previous) =>
                    previous && { ...previous, value: event.target.value },
                )
              }
            >
              {statusChoices.map((status) => (
                <MenuItem key={status} value={status}>
                  {getWorkItemStatusLabel(status, definition)}
                </MenuItem>
              ))}
            </TextField>
          ) : editingSection && editing?.sectionDraft !== undefined ? (
            renderSectionEditor(editingSection)
          ) : (
            <ResolutionTextEditor
              label="Merged content"
              disabled={disabled}
              organizationId={proposal.organizationId}
              projectId={proposal.projectId}
              value={typeof editing?.value === "string" ? editing.value : ""}
              onChange={(value) =>
                setEditing((previous) => previous && { ...previous, value })
              }
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditing(null)}>Cancel</Button>
          <Button
            disabled={
              disabled ||
              Boolean(jsonError) ||
              (editing?.item.path === "status" &&
                presentation.kind === "work-item" &&
                !statusChoices.includes(String(editing.value)))
            }
            onClick={() => {
              if (editing) {
                const { sectionDraft, value } = editing;
                // Section editors emit serialized content. Preserve the version's storage shape.
                const merged: unknown =
                  sectionDraft === undefined ||
                  sectionDraft ===
                    (typeof value === "string"
                      ? value
                      : (JSON.stringify(value) ?? ""))
                    ? value
                    : sectionDraft === ""
                      ? undefined
                      : typeof value === "string"
                        ? sectionDraft
                        : JSON.parse(sectionDraft);
                saveHandEdit(editing.item, merged);
              }
              setEditing(null);
            }}
          >
            Save edit
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

function ItemAgentStatus({
  agent,
  disabled,
  onShowConversation,
  onRetry,
}: {
  agent: ItemAgentMerge;
  disabled: boolean;
  onShowConversation: () => void;
  onRetry: () => void;
}) {
  const showConversation = (
    <Button
      size="small"
      data-testid="resolution-agent-show-conversation"
      onClick={onShowConversation}
    >
      Show conversation
    </Button>
  );
  if (agent.failure) {
    return (
      <Alert
        severity="error"
        data-testid="resolution-agent-failed"
        action={
          <Stack direction="row" spacing={1}>
            {showConversation}
            <Button
              size="small"
              disabled={disabled}
              data-testid="resolution-agent-retry"
              onClick={onRetry}
            >
              Try again
            </Button>
          </Stack>
        }
      >
        {agent.failure}
      </Alert>
    );
  }

  return (
    <Stack
      direction="row"
      spacing={1}
      role="status"
      data-testid="resolution-agent-status"
      sx={{ alignItems: "center" }}
    >
      {agent.appliedMessageId ? null : (
        <CircularProgress size={16} aria-hidden />
      )}
      <Typography variant="body2" color="text.secondary">
        {agent.appliedMessageId
          ? "The agent’s merge is in Merged. A revised merge from the conversation replaces it."
          : "An agent is merging this item. Its merge will appear here as Merged."}
      </Typography>
      {showConversation}
    </Stack>
  );
}

/** The item as handed to an agent: both versions, the basis, and how the editor names it. */
function mergeItemFor(
  item: ResolutionItem,
  label: string,
): ProposalItemMergeItem {
  return {
    path: item.path,
    ...(item.requirementId ? { requirementId: item.requirementId } : {}),
    label,
    ...(item.original !== undefined ? { original: item.original } : {}),
    ...(item.current !== undefined ? { current: item.current } : {}),
    ...(item.proposed !== undefined ? { proposal: item.proposed } : {}),
  };
}
