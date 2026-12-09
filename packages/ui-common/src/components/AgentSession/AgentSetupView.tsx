import { AttachmentDropZone } from "./AttachmentDropZone";
import { AttachmentChips } from "./AttachmentChips";
import { SESSION_METHOD_ICONS } from "./sessionMethodIcons";
import type { useFileAttachments } from "./runtime/hooks/useFileAttachments";
import type { SvgIconComponent } from "@mui/icons-material";
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  cardActionAreaClasses,
  CardContent,
  Checkbox,
  FormControlLabel,
  Radio,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import Paper from "@mui/material/Paper";
import { type ReactNode, useMemo, useState } from "react";
import type {
  AgentSessionMethod,
  CodingServiceOption,
  CodingSetupStep,
} from "../AgentSessions/types.js";
import type { ProjectModeSelection, ServicePlaceChoice } from "../../api";
import type { ProjectModeCatalogEntry } from "../../agents/coordination/projectModeCatalog";
import type { SessionMethod } from "../../agents/coordination/types";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import type { MachineDto } from "../../api";
import {
  ConversationStartRunRequestDtoProviderEnum,
  type ConversationStartRunRequestDtoReasoningEffortEnum,
} from "../../api";
import {
  SESSION_METHOD_GROUP_LISTINGS,
  SESSION_METHOD_REGISTRY,
  type SessionMethodGroup as RegistrySessionMethodGroup,
  type SessionMethodStep,
  type SessionMethodTone,
} from "../../agents/coordination/sessionMethodRegistry";
import type { RuntimeModelCatalogSource } from "./useRuntimeModelCatalog";
import { RuntimeModelSelector } from "./RuntimeModelSelector";
import { PromptEditor } from "./PromptEditor";
import { TaskPreviewCard } from "./TaskPreviewCard";
import { DesignCoverageSummary } from "./DesignCoverageSummary";
import type { DesignCoverage } from "../../data/hooks/useDesignCoverage";
import { WorkInSelect } from "./WorkInSelect";
import { placeFor } from "./launchPlaceChoices";
import type {
  ServicePlacesEntry,
  ServicePlacesState,
} from "./runtime/hooks/useServicePlaces";
import type { SuggestBranchName } from "./runtime/hooks/useBranchNameSuggester";
import {
  useOpenNameFields,
  type RegisterOpenNameField,
} from "./useOpenNameFields";
import type { MachineResolutionMode } from "./runtime/coding/useMachineResolution";
import type { AgentBridgeRecoveryState } from "./agentBridgeRecoveryState";
import { ServiceDirectoryBindingControl } from "../Services/ServiceDirectoryBindingControl";

const TASK_CONTEXT_HEIGHT_LIMIT_PX = 400;

interface SessionMethodOption {
  value: AgentSessionMethod;
  label: string;
  description: string;
  Icon: SvgIconComponent;
  steps?: readonly SessionMethodStep[];
}

interface SessionMethodGroupUi {
  label: string;
  tone: SessionMethodTone;
  options: readonly SessionMethodOption[];
}

const GROUP_LABEL: Record<RegistrySessionMethodGroup, string> = {
  work: "Work",
  design: "System Design",
  debug: "Debug",
  split: "Split",
};

const SESSION_METHOD_GROUPS: readonly SessionMethodGroupUi[] =
  SESSION_METHOD_GROUP_LISTINGS.map((listing): SessionMethodGroupUi => {
    const options: SessionMethodOption[] = listing.methods.map((method) => {
      const config = SESSION_METHOD_REGISTRY[method];
      return {
        value: method,
        label: config.label,
        description: config.description,
        Icon: SESSION_METHOD_ICONS[config.iconKey],
        ...(config.steps ? { steps: config.steps } : {}),
      };
    });
    return {
      label: GROUP_LABEL[listing.group],
      tone: listing.tone,
      options,
    };
  });

const cardGridSx = {
  display: "grid",
  gridTemplateColumns: {
    xs: "1fr",
    sm: "repeat(2, minmax(0, 1fr))",
    lg: "repeat(3, minmax(0, 1fr))",
  },
  gap: 1.5,
};

const sessionMethodGridSx = {
  display: "flex",
  flexWrap: "wrap",
  gap: 1.5,
  "& > *": {
    flex: { xs: "1 1 100%", sm: "0 0 300px" },
  },
} as const;

const matchesSearch = (
  services: readonly CodingServiceOption[],
  searchValue: string,
): CodingServiceOption[] => {
  const normalizedSearch = searchValue.trim().toLowerCase();
  if (normalizedSearch.length === 0) return [...services];
  return services.filter((service) =>
    service.name.toLowerCase().includes(normalizedSearch),
  );
};

/** The Service search box appears only once the list is long enough to need it. */
const SERVICE_SEARCH_MIN_SERVICES = 10;

const NOT_RETURNED_ENTRY: ServicePlacesEntry = {
  status: "error",
  message: "Where this Service can work was not returned for this machine.",
};

const pickerSummary = (description: string): string =>
  description.trim().match(/^.*?[.!?](?=\s|$)/s)?.[0] ?? description.trim();

interface SelectionCardProps {
  title: string;
  description: string;
  selected: boolean;
  disabled: boolean;
  testId: string;
  onClick: () => void;
  recordId?: string;
  leading?: ReactNode;
  tone: SessionMethodTone;
  steps?: readonly SessionMethodStep[];
  /** Existing design artifacts; shown only on the System Design method. */
  coverage?: DesignCoverage | null;
}

const SelectionCard = ({
  title,
  description,
  selected,
  disabled,
  testId,
  onClick,
  recordId,
  leading = null,
  tone,
  steps,
  coverage = null,
}: SelectionCardProps) => {
  // A suggestion only, so selection styling takes precedence over it.
  const emphasized =
    !selected && coverage !== null && !coverage.diagram && !coverage.mockup;
  // A selected card is one solid tone fill. Its `dark` shade keeps the white
  // contrast text at 4.5:1 or better in both light and dark mode, which holds
  // only with no paper overlay: dark-mode Paper adds a 5% white gradient.
  const filledTextColor = `${tone}.contrastText`;
  const titleColor = selected ? filledTextColor : undefined;
  const bodyColor = selected ? filledTextColor : "text.secondary";

  return (
    <Card
      variant="outlined"
      data-testid={emphasized ? "coding-design-coverage-emphasis" : undefined}
      sx={(theme) => {
        const toneColor = theme.palette[tone];
        return {
          borderColor: selected ? toneColor.dark : toneColor.main,
          bgcolor: selected ? toneColor.dark : theme.palette.background.paper,
          backgroundImage: selected ? "none" : undefined,
          transition: theme.transitions.create([
            "border-color",
            "background-color",
          ]),
          "&:hover": {
            bgcolor: selected
              ? toneColor.dark
              : theme.palette.background.default,
            borderColor: toneColor.dark,
          },
          ...(emphasized
            ? {
                borderColor: theme.palette.warning.main,
                borderWidth: 1.5,
                boxShadow: `0 0 0 3px ${theme.palette.warning.light}`,
                "&:hover": {
                  bgcolor: theme.palette.background.default,
                  borderColor: theme.palette.warning.main,
                },
              }
            : {}),
        };
      }}
    >
      <CardActionArea
        onClick={onClick}
        disabled={disabled}
        data-testid={testId}
        aria-pressed={selected}
        {...(recordId ? { "data-mode-id": recordId } : {})}
        sx={(theme) => ({
          height: "100%",
          alignItems: "stretch",
          // MUI paints a translucent layer over the whole action area on hover
          // and focus. On a solid fill it muddies the colour, and it also
          // covers the chips. The card's own colour shows hover instead, and
          // keyboard focus gets a solid outline.
          [`& .${cardActionAreaClasses.focusHighlight}`]: { display: "none" },
          // The app's global `button:focus` style would leave the browser's blue
          // ring on a clicked card. Keyboard focus is outlined below.
          "&:focus, &:focus-visible": { outline: "none" },
          [`&.${cardActionAreaClasses.focusVisible}`]: {
            // On a filled card the outline sits on the tone itself.
            outline: `2px solid ${
              selected
                ? theme.palette[tone].contrastText
                : theme.palette[tone].main
            }`,
            outlineOffset: -2,
          },
        })}
      >
        <CardContent sx={{ height: "100%" }}>
          <Stack spacing={1.25} sx={{ height: "100%" }}>
            <Stack direction="row" spacing={1} alignItems="center">
              {leading ? (
                <Box
                  aria-hidden="true"
                  sx={{
                    display: "flex",
                    color: selected ? filledTextColor : "action.active",
                  }}
                >
                  {leading}
                </Box>
              ) : null}
              <Typography
                variant="subtitle1"
                fontWeight={600}
                color={titleColor}
              >
                {title}
              </Typography>
            </Stack>
            <Typography variant="body2" color={bodyColor}>
              {description}
            </Typography>
            {coverage ? <DesignCoverageSummary coverage={coverage} /> : null}
            {steps && steps.length > 0 ? (
              <Box
                component="ul"
                sx={{
                  m: 0,
                  pl: 2.5,
                  display: "flex",
                  flexDirection: "column",
                  gap: 0.25,
                }}
              >
                {steps.map((step) => (
                  <Typography
                    key={step.name}
                    component="li"
                    variant="body2"
                    color={bodyColor}
                  >
                    <Box component="span" sx={{ fontWeight: 600 }}>
                      {step.name}
                    </Box>
                    {step.gloss ? ` — ${step.gloss}` : null}
                  </Typography>
                ))}
              </Box>
            ) : null}
          </Stack>
        </CardContent>
      </CardActionArea>
    </Card>
  );
};

interface ServiceSelectionRowProps {
  service: CodingServiceOption;
  fallbackDescription: string;
  selected: boolean;
  disabled: boolean;
  selectionMode: "multiple" | "single";
  testId: "coding-service-row" | "coding-launch-service-row";
  onChange: () => void;
}

const ServiceSelectionRow = ({
  service,
  fallbackDescription,
  selected,
  disabled,
  selectionMode,
  testId,
  onChange,
}: ServiceSelectionRowProps) => (
  <Paper
    component="label"
    variant="outlined"
    data-testid={testId}
    data-service-id={service.id}
    aria-disabled={disabled}
    sx={(theme) => ({
      alignItems: "center",
      bgcolor: selected ? theme.palette.action.selected : undefined,
      borderColor: selected ? theme.palette.primary.main : undefined,
      cursor: disabled ? "default" : "pointer",
      display: "flex",
      height: 40,
      maxHeight: 40,
      minWidth: 0,
      opacity: disabled ? theme.palette.action.disabledOpacity : 1,
      overflow: "hidden",
      px: 0.5,
      transition: theme.transitions.create([
        "border-color",
        "background-color",
      ]),
    })}
  >
    {selectionMode === "multiple" ? (
      <Checkbox
        checked={selected}
        disabled={disabled}
        onChange={onChange}
        size="small"
        slotProps={{
          input: { "aria-label": `Select ${service.name}` },
        }}
        sx={{ p: 0.5, mr: 0.5 }}
      />
    ) : (
      <Radio
        checked={selected}
        disabled={disabled}
        name="coding-launch-service"
        onChange={onChange}
        size="small"
        slotProps={{
          input: { "aria-label": `Launch from ${service.name}` },
        }}
        sx={{ p: 0.5, mr: 0.5 }}
      />
    )}
    <Typography
      variant="body2"
      fontWeight={600}
      noWrap
      sx={{ flexShrink: 0, maxWidth: "40%", mr: 1 }}
    >
      {service.name}
    </Typography>
    <Typography
      variant="caption"
      color="text.secondary"
      data-testid="coding-service-description"
      sx={{
        display: "-webkit-box",
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: 2,
      }}
    >
      {service.description || fallbackDescription}
    </Typography>
  </Paper>
);

interface ServiceListEntryProps {
  service: CodingServiceOption;
  fallbackDescription: string;
  selected: boolean;
  selectionLocked: boolean;
  repositoryPath: string;
  machineId: string | null;
  onToggle: () => void;
}

/**
 * One Service in the list. A Service with a repository path on the chosen
 * machine shows it with Update directory; one without is greyed out and cannot
 * be newly selected until its repository path is set.
 */
const ServiceListEntry = ({
  service,
  fallbackDescription,
  selected,
  selectionLocked,
  repositoryPath,
  machineId,
  onToggle,
}: ServiceListEntryProps) => {
  const hasPath = repositoryPath.length > 0;
  // A selected Service can always be unselected, even if its path went away.
  const rowDisabled = selectionLocked || (!hasPath && !selected);

  return (
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      useFlexGap
      sx={{ flexWrap: "wrap" }}
      data-testid="coding-service-entry"
    >
      <Box sx={{ flex: "1 1 260px", minWidth: 0 }}>
        <ServiceSelectionRow
          service={service}
          fallbackDescription={fallbackDescription}
          selected={selected}
          disabled={rowDisabled}
          selectionMode="multiple"
          testId="coding-service-row"
          onChange={onToggle}
        />
      </Box>
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        sx={{ minWidth: 0, maxWidth: "100%" }}
      >
        {hasPath ? (
          <Typography
            variant="caption"
            component="code"
            color="text.secondary"
            noWrap
            title={repositoryPath}
            data-testid="coding-service-path"
            data-service-id={service.id}
            sx={{ maxWidth: 260 }}
          >
            {repositoryPath}
          </Typography>
        ) : (
          <Typography
            variant="caption"
            color="text.secondary"
            data-testid="coding-service-no-path"
            data-service-id={service.id}
          >
            No repository path on this machine.
          </Typography>
        )}
        <ServiceDirectoryBindingControl
          inline
          serviceId={service.id}
          serviceName={service.name}
          machineId={machineId}
          isBound={hasPath}
          showPath={false}
          unboundLabel="Set repository path"
        />
      </Stack>
    </Stack>
  );
};

interface WorkInChoicesProps {
  serviceIds: readonly string[];
  launchServiceId: string;
  serviceNames: ReadonlyMap<string, string>;
  lockedBranch: string | null;
  servicePlaces: ServicePlacesState;
  disabled: boolean;
  sessionChoice: ServicePlaceChoice | null;
  perServiceChoices: Readonly<Record<string, ServicePlaceChoice>> | null;
  suggestBranchName: SuggestBranchName | null;
  registerOpenNameField: RegisterOpenNameField;
  onBranchQueryChange: (query: string) => void;
  onChangeSession: (choice: ServicePlaceChoice) => void;
  onChangeService: (choice: ServicePlaceChoice) => void;
  onTogglePerService: (enabled: boolean) => void;
}

const WorkInChoices = ({
  serviceIds,
  launchServiceId,
  serviceNames,
  lockedBranch,
  servicePlaces,
  disabled,
  sessionChoice,
  perServiceChoices,
  suggestBranchName,
  registerOpenNameField,
  onBranchQueryChange,
  onChangeSession,
  onChangeService,
  onTogglePerService,
}: WorkInChoicesProps) => {
  const perService = perServiceChoices !== null;

  // A Plan's branch needs no read from the machine.
  if (lockedBranch === null && servicePlaces.status !== "ready") {
    return servicePlaces.status === "unavailable" ? (
      <Alert severity="error" data-testid="coding-work-in-unavailable">
        Where each Service can work could not be loaded: {servicePlaces.message}
      </Alert>
    ) : (
      <Skeleton
        variant="rounded"
        height={40}
        data-testid="coding-work-in-loading"
      />
    );
  }

  const entryFor = (serviceId: string): ServicePlacesEntry =>
    servicePlaces.status === "ready"
      ? (servicePlaces.byServiceId[serviceId] ?? NOT_RETURNED_ENTRY)
      : NOT_RETURNED_ENTRY;
  const searching = servicePlaces.status === "ready" && servicePlaces.searching;
  const searchError =
    servicePlaces.status === "ready" ? servicePlaces.searchError : null;
  const sharedProps = {
    lockedBranch,
    searching,
    searchError,
    disabled,
    suggestBranchName,
    registerOpenNameField,
    onBranchQueryChange,
  };

  return (
    <Stack spacing={1.5}>
      {perService ? (
        serviceIds.map((serviceId) => (
          <Stack key={serviceId} spacing={0.5}>
            <Typography variant="caption" color="text.secondary">
              {serviceNames.get(serviceId) ?? "Service"}
            </Typography>
            <WorkInSelect
              {...sharedProps}
              serviceId={serviceId}
              entry={entryFor(serviceId)}
              value={placeFor(serviceId, { sessionChoice, perServiceChoices })}
              branchNameServiceIds={[serviceId]}
              onChange={onChangeService}
            />
          </Stack>
        ))
      ) : (
        <WorkInSelect
          {...sharedProps}
          serviceId={launchServiceId}
          entry={entryFor(launchServiceId)}
          value={sessionChoice}
          branchNameServiceIds={serviceIds}
          onChange={onChangeSession}
        />
      )}
      {lockedBranch === null ? (
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={perService}
              onChange={(_event, checked) => onTogglePerService(checked)}
            />
          }
          label="Use a different branch or worktree per Service"
          disabled={disabled}
          data-testid="coding-work-in-per-service-checkbox"
          sx={{ alignSelf: "flex-start" }}
        />
      ) : null}
    </Stack>
  );
};

export interface AgentSetupViewProps {
  /** Retained for callers during the step-collapse migration; rendering is no longer step-gated. */
  step: CodingSetupStep;
  primaryServices: CodingServiceOption[];
  additionalServices: CodingServiceOption[];
  loadingServices: boolean;
  /** Why the Service list failed to load; null when it loaded. */
  servicesError: string | null;
  selectedServiceId: string | null;
  selectedServiceIds: string[];
  isMultiServiceMode: boolean;
  serviceSelectionLocked: boolean;
  onSelectService: (serviceId: string) => void;
  onToggleService: (serviceId: string) => void;
  onContinueToSelection: () => void;
  onBackToSessionMethod: () => void;
  sessionMethod: AgentSessionMethod | null;
  onSelectSessionMethod: (method: AgentSessionMethod) => void;
  compatibleSessionMethods: readonly SessionMethod[];
  projectModeCatalog: readonly ProjectModeCatalogEntry[];
  projectModeCatalogLoading: boolean;
  projectModeCatalogError: string | null;
  projectModeSelection: ProjectModeSelection | null;
  onSelectProjectMode: (selection: ProjectModeSelection) => void;
  recoveryState: AgentBridgeRecoveryState;
  /** Repository path by Service id on the selected machine; Services without one are absent. */
  repositoryPaths: Readonly<Record<string, string>>;
  /** A Plan's branch; when set, Work in shows it and cannot be changed. */
  lockedWorktreeBranch: string | null;
  servicePlaces: ServicePlacesState;
  /** Names a new worktree after the work item; null when there is none. */
  suggestBranchName: SuggestBranchName | null;
  onBranchQueryChange: (query: string) => void;
  /** The one choice for every Service; null is the default (main folder). */
  sessionPlaceChoice: ServicePlaceChoice | null;
  /** Per-Service choices by Service id; null while "Choose per Service" is off. */
  perServicePlaceChoices: Readonly<Record<string, ServicePlaceChoice>> | null;
  onChangeSessionPlace: (choice: ServicePlaceChoice) => void;
  onChangeServicePlace: (choice: ServicePlaceChoice) => void;
  onTogglePerServicePlaces: (enabled: boolean) => void;
  launchServiceId?: string | null;
  onSelectLaunchService?: (serviceId: string) => void;
  hasActiveRun: boolean;
  canStartCoding: boolean;
  onStartValidation?: () => void;
  startingValidation?: boolean;
  skipServiceSelection?: boolean;
  promptAttachments?: ReturnType<typeof useFileAttachments>;
  promptDraft: string;
  onPromptDraftChange: (value: string) => void;
  onSubmitPrompt: () => void;
  onBackToSelection: () => void;
  submittingPrompt: boolean;
  launchErrorMessages: readonly string[];
  /** The machine whose CLI offers the model choices; null until one is picked. */
  catalogSource: RuntimeModelCatalogSource | null;
  /** Null until the picked machine's CLI catalog has loaded. */
  promptProvider: ConversationStartRunRequestDtoProviderEnum | null;
  promptModel: string | null;
  promptReasoningEffort: ConversationStartRunRequestDtoReasoningEffortEnum | null;
  promptFastMode: boolean;
  onPromptProviderChange: (
    provider: ConversationStartRunRequestDtoProviderEnum,
  ) => void;
  onPromptModelChange: (model: string | null) => void;
  onPromptReasoningEffortChange: (
    effort: ConversationStartRunRequestDtoReasoningEffortEnum | null,
  ) => void;
  onPromptFastModeChange: (fastMode: boolean) => void;
  taskData?: WorkItemResponseDto | null;
  /** Null while unknown, unreadable, or System Design is not offered. */
  designCoverage: DesignCoverage | null;
  machines: MachineDto[];
  machineMode: MachineResolutionMode;
  selectedMachineId: string | null;
  onSelectMachine: (machineId: string) => void;
  /**
   * Opens Service creation from the no-Service state. Null when the host
   * cannot open the Create Service modal, in which case the state explains
   * the missing Service without an action.
   */
  onAddService: (() => void) | null;
}

export const AgentSetupView = ({
  primaryServices,
  additionalServices,
  loadingServices,
  servicesError,
  selectedServiceId,
  selectedServiceIds,
  isMultiServiceMode,
  serviceSelectionLocked,
  onSelectService,
  onToggleService,
  sessionMethod,
  onSelectSessionMethod,
  compatibleSessionMethods,
  projectModeCatalog,
  projectModeCatalogLoading,
  projectModeCatalogError,
  projectModeSelection,
  onSelectProjectMode,
  recoveryState,
  repositoryPaths,
  lockedWorktreeBranch,
  servicePlaces,
  suggestBranchName,
  onBranchQueryChange,
  sessionPlaceChoice,
  perServicePlaceChoices,
  onChangeSessionPlace,
  onChangeServicePlace,
  onTogglePerServicePlaces,
  launchServiceId,
  onSelectLaunchService,
  canStartCoding,
  onStartValidation,
  startingValidation,
  skipServiceSelection,
  promptAttachments,
  promptDraft,
  onPromptDraftChange,
  onSubmitPrompt,
  submittingPrompt,
  launchErrorMessages,
  catalogSource,
  promptProvider,
  promptModel,
  promptReasoningEffort,
  promptFastMode,
  onPromptProviderChange,
  onPromptModelChange,
  onPromptReasoningEffortChange,
  onPromptFastModeChange,
  taskData = null,
  designCoverage,
  machines,
  machineMode,
  selectedMachineId,
  onSelectMachine,
  onAddService,
}: AgentSetupViewProps) => {
  const [serviceSearchValue, setServiceSearchValue] = useState("");
  const { nameOpen, registerOpenNameField } = useOpenNameFields();
  // The prompt editor's keyboard shortcut submits even while the button is off.
  const handleSubmitPrompt = (): void => {
    if (!nameOpen) {
      onSubmitPrompt();
    }
  };
  const submitDisabledReason = nameOpen
    ? "Accept or cancel the new branch name before submitting."
    : canStartCoding
      ? null
      : "Complete the Service, repository, runtime, and machine setup before submitting.";
  const compatibleSessionMethodGroups = useMemo(() => {
    const compatibleMethods = new Set(compatibleSessionMethods);
    return SESSION_METHOD_GROUPS.map((group) => ({
      ...group,
      options: group.options.filter(({ value }) =>
        compatibleMethods.has(value as SessionMethod),
      ),
    })).filter(({ options }) => options.length > 0);
  }, [compatibleSessionMethods]);
  const combinedServices = [...primaryServices, ...additionalServices];
  const showServiceSearch =
    combinedServices.length >= SERVICE_SEARCH_MIN_SERVICES;
  const activeServiceSearch = showServiceSearch ? serviceSearchValue : "";
  const filteredPrimaryServices = useMemo(
    () => matchesSearch(primaryServices, activeServiceSearch),
    [primaryServices, activeServiceSearch],
  );
  const filteredAdditionalServices = useMemo(
    () => matchesSearch(additionalServices, activeServiceSearch),
    [additionalServices, activeServiceSearch],
  );
  const hasFilteredServices =
    filteredPrimaryServices.length > 0 || filteredAdditionalServices.length > 0;
  const isValidation = sessionMethod === "validation";
  const serviceNames = useMemo(
    () =>
      new Map(combinedServices.map((service) => [service.id, service.name])),
    // combinedServices is rebuilt from the two stable lists each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [primaryServices, additionalServices],
  );

  const isServiceSelected = (id: string) =>
    isMultiServiceMode
      ? selectedServiceIds.includes(id)
      : selectedServiceId === id;
  const handleServiceClick = (id: string) =>
    isMultiServiceMode ? onToggleService(id) : onSelectService(id);

  const promptPlaceholder =
    sessionMethod === "open"
      ? "Describe what you'd like to discuss or work on."
      : undefined;

  return (
    <Stack
      spacing={2}
      data-testid="coding-setup-one-screen"
      sx={{ minWidth: 0 }}
    >
      {taskData ? (
        <TaskPreviewCard
          task={taskData}
          defaultExpanded
          collapseOnEscape={false}
          bodyHeightLimit={TASK_CONTEXT_HEIGHT_LIMIT_PX}
        />
      ) : null}

      <Card variant="outlined" data-testid="coding-setup-session-method">
        <CardContent>
          <Stack
            component="fieldset"
            disabled={submittingPrompt}
            spacing={3}
            sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}
          >
            <Box>
              <Typography variant="h6">Session setup</Typography>
              <Typography variant="body2" color="text.secondary">
                Choose the session method and configure the complete launch in
                one place. Nothing is materialized until you submit the prompt.
              </Typography>
            </Box>
            <Stack spacing={2.5}>
              {compatibleSessionMethodGroups.map((group) => (
                <Box key={group.label}>
                  <Typography
                    variant="subtitle2"
                    color="text.secondary"
                    sx={{ mb: 1 }}
                  >
                    {group.label}
                  </Typography>
                  <Box sx={sessionMethodGridSx}>
                    {group.options.map(
                      ({ value, label, description, Icon, steps }) => (
                        <SelectionCard
                          key={value}
                          title={label}
                          description={description}
                          selected={
                            !projectModeSelection && sessionMethod === value
                          }
                          disabled={false}
                          testId={`coding-method-card-${value}`}
                          onClick={() => onSelectSessionMethod(value)}
                          leading={<Icon color="inherit" />}
                          tone={group.tone}
                          steps={steps}
                          coverage={value === "design" ? designCoverage : null}
                        />
                      ),
                    )}
                  </Box>
                </Box>
              ))}
            </Stack>
            {taskData ? (
              <Box data-testid="coding-project-mode-catalog">
                <Typography
                  variant="subtitle2"
                  color="text.secondary"
                  sx={{ mb: 1 }}
                >
                  Agent Modes
                </Typography>
                {projectModeCatalogLoading ? (
                  <Box
                    sx={cardGridSx}
                    data-testid="coding-project-mode-loading"
                  >
                    {[0, 1].map((index) => (
                      <Card variant="outlined" key={index}>
                        <CardContent>
                          <Stack spacing={1}>
                            <Skeleton variant="text" width="55%" />
                            <Skeleton variant="text" width="90%" />
                            <Skeleton variant="text" width="75%" />
                          </Stack>
                        </CardContent>
                      </Card>
                    ))}
                  </Box>
                ) : null}
                {!projectModeCatalogLoading && projectModeCatalogError ? (
                  <Alert severity="error">{projectModeCatalogError}</Alert>
                ) : null}
                {!projectModeCatalogLoading &&
                !projectModeCatalogError &&
                projectModeCatalog.length === 0 ? (
                  <Alert severity="info">
                    No Agent Modes are available for this work item.
                  </Alert>
                ) : null}
                {!projectModeCatalogLoading && !projectModeCatalogError ? (
                  <Box sx={sessionMethodGridSx}>
                    {projectModeCatalog.map((mode) => (
                      <SelectionCard
                        key={mode.selection.modeId}
                        title={mode.name}
                        description={pickerSummary(mode.description)}
                        selected={
                          projectModeSelection?.modeId === mode.selection.modeId
                        }
                        disabled={false}
                        testId="coding-project-mode-card"
                        recordId={mode.selection.modeId}
                        onClick={() => onSelectProjectMode(mode.selection)}
                        tone="info"
                      />
                    ))}
                  </Box>
                ) : null}
              </Box>
            ) : null}
            {isValidation ? (
              <Button
                type="button"
                variant="contained"
                onClick={onStartValidation}
                disabled={Boolean(startingValidation) || !onStartValidation}
                data-testid="coding-setup-start-validation-button"
              >
                {startingValidation
                  ? "Starting..."
                  : "Start Validation Session"}
              </Button>
            ) : null}
          </Stack>
        </CardContent>
      </Card>

      {!isValidation && !skipServiceSelection ? (
        <Card variant="outlined" data-testid="coding-setup-selection">
          <CardContent>
            <Stack
              component="fieldset"
              disabled={submittingPrompt}
              spacing={3}
              sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}
            >
              <Box>
                <Typography variant="h6">Services and workspaces</Typography>
                <Typography variant="body2" color="text.secondary">
                  Select every Service the session may use, choose where each
                  one works, and choose the launch Service.
                </Typography>
              </Box>

              <Stack spacing={1.5}>
                <Typography variant="subtitle2">Services</Typography>
                {showServiceSearch ? (
                  <TextField
                    label="Search services"
                    value={serviceSearchValue}
                    onChange={(event) =>
                      setServiceSearchValue(event.target.value)
                    }
                    placeholder="Filter services by name"
                    fullWidth
                    data-testid="coding-service-search"
                  />
                ) : null}
                {loadingServices ? (
                  <Box sx={cardGridSx}>
                    {[0, 1, 2].map((index) => (
                      <Card variant="outlined" key={index}>
                        <CardContent>
                          <Stack spacing={1}>
                            <Skeleton variant="text" width="55%" />
                            <Skeleton variant="text" width="90%" />
                            <Skeleton variant="text" width="35%" />
                          </Stack>
                        </CardContent>
                      </Card>
                    ))}
                  </Box>
                ) : null}
                {!loadingServices && filteredPrimaryServices.length > 0 ? (
                  <Stack spacing={1}>
                    <Typography variant="caption" color="text.secondary">
                      Task Services
                    </Typography>
                    <Stack spacing={0.5}>
                      {filteredPrimaryServices.map((service) => (
                        <ServiceListEntry
                          key={service.id}
                          service={service}
                          fallbackDescription="Linked to this task"
                          selected={isServiceSelected(service.id)}
                          selectionLocked={serviceSelectionLocked}
                          repositoryPath={repositoryPaths[service.id] ?? ""}
                          machineId={selectedMachineId}
                          onToggle={() => handleServiceClick(service.id)}
                        />
                      ))}
                    </Stack>
                  </Stack>
                ) : null}
                {!loadingServices && filteredAdditionalServices.length > 0 ? (
                  <Stack spacing={1}>
                    <Typography variant="caption" color="text.secondary">
                      Other Services
                    </Typography>
                    <Stack spacing={0.5}>
                      {filteredAdditionalServices.map((service) => (
                        <ServiceListEntry
                          key={service.id}
                          service={service}
                          fallbackDescription="Available in this project"
                          selected={isServiceSelected(service.id)}
                          selectionLocked={serviceSelectionLocked}
                          repositoryPath={repositoryPaths[service.id] ?? ""}
                          machineId={selectedMachineId}
                          onToggle={() => handleServiceClick(service.id)}
                        />
                      ))}
                    </Stack>
                  </Stack>
                ) : null}
                {!loadingServices &&
                combinedServices.length === 0 &&
                servicesError !== null ? (
                  <Alert
                    severity="error"
                    data-testid="coding-setup-services-error"
                  >
                    Services could not be loaded: {servicesError}
                  </Alert>
                ) : null}
                {!loadingServices &&
                combinedServices.length === 0 &&
                servicesError === null ? (
                  <Stack spacing={1.5} data-testid="coding-setup-no-service">
                    <Typography variant="subtitle2">
                      This project has no Service yet
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      A Service is the code base a coding session works in. Add
                      one to continue.
                    </Typography>
                    {onAddService ? (
                      <Box>
                        <Button
                          variant="contained"
                          onClick={onAddService}
                          data-testid="coding-setup-add-service"
                        >
                          Add a service
                        </Button>
                      </Box>
                    ) : null}
                  </Stack>
                ) : null}
                {!loadingServices &&
                combinedServices.length > 0 &&
                !hasFilteredServices ? (
                  <Alert severity="info">
                    No services match the current search.
                  </Alert>
                ) : null}
              </Stack>

              {selectedServiceIds.length > 1 ? (
                <Stack spacing={1.5}>
                  <Box>
                    <Typography variant="subtitle2">Launch from</Typography>
                    <Typography variant="body2" color="text.secondary">
                      Choose the selected Service that anchors the session's
                      process and working directory.
                    </Typography>
                  </Box>
                  <Stack
                    spacing={0.5}
                    role="radiogroup"
                    aria-label="Launch from"
                  >
                    {selectedServiceIds.map((id) => {
                      const service = combinedServices.find(
                        (item) => item.id === id,
                      );
                      if (!service) return null;
                      return (
                        <ServiceSelectionRow
                          key={id}
                          service={service}
                          fallbackDescription="Start the agent here; the other selected Services remain in scope."
                          selected={launchServiceId === id}
                          disabled={false}
                          selectionMode="single"
                          testId="coding-launch-service-row"
                          onChange={() => onSelectLaunchService?.(id)}
                        />
                      );
                    })}
                  </Stack>
                </Stack>
              ) : null}

              <Stack spacing={1.5} data-testid="coding-work-in">
                <Box>
                  <Typography variant="subtitle2">Work in</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Where the selected Services work. The main folder stays on
                    its current branch unless you pick a worktree.
                  </Typography>
                </Box>
                {selectedServiceIds.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    Select at least one Service to choose where it works.
                  </Typography>
                ) : (
                  <WorkInChoices
                    serviceIds={selectedServiceIds}
                    launchServiceId={launchServiceId ?? selectedServiceIds[0]}
                    serviceNames={serviceNames}
                    lockedBranch={lockedWorktreeBranch}
                    servicePlaces={servicePlaces}
                    disabled={submittingPrompt}
                    sessionChoice={sessionPlaceChoice}
                    perServiceChoices={perServicePlaceChoices}
                    suggestBranchName={suggestBranchName}
                    registerOpenNameField={registerOpenNameField}
                    onBranchQueryChange={onBranchQueryChange}
                    onChangeSession={onChangeSessionPlace}
                    onChangeService={onChangeServicePlace}
                    onTogglePerService={onTogglePerServicePlaces}
                  />
                )}
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {!isValidation ? (
        <Card variant="outlined" data-testid="coding-setup-prompt">
          <CardContent>
            <Stack
              component="fieldset"
              disabled={submittingPrompt}
              spacing={3}
              sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}
            >
              <Box>
                <Typography variant="h6">Agent and prompt</Typography>
                <Typography variant="body2" color="text.secondary">
                  Review the runtime choices and submit the initial prompt to
                  materialize the session.
                </Typography>
              </Box>
              <Stack spacing={1.5} data-testid="coding-runtime-configuration">
                <RuntimeModelSelector
                  testIdPrefix="coding-agent"
                  catalogSource={catalogSource}
                  provider={promptProvider}
                  model={promptModel}
                  reasoningEffort={promptReasoningEffort}
                  fastMode={promptFastMode}
                  onProviderChange={onPromptProviderChange}
                  onModelChange={onPromptModelChange}
                  onReasoningEffortChange={onPromptReasoningEffortChange}
                  onFastModeChange={onPromptFastModeChange}
                  machineSelection={{
                    machines,
                    machineMode,
                    selectedMachineId,
                    onSelectMachine: onSelectMachine,
                    recoveryState,
                  }}
                />
              </Stack>
              <AttachmentDropZone
                testId="initial-prompt-attachment-drop-zone"
                scopeKey={selectedMachineId ?? ""}
                attachments={
                  promptAttachments ?? { canDrop: false, drop: () => undefined }
                }
              >
                {promptAttachments?.rejection ? (
                  <Alert
                    severity="error"
                    data-testid="run-attachment-rejection"
                  >
                    {promptAttachments.rejection}
                  </Alert>
                ) : null}
                {promptAttachments ? (
                  <AttachmentChips attachments={promptAttachments} />
                ) : null}
                <PromptEditor
                  prompt={promptDraft}
                  submittingPrompt={submittingPrompt}
                  submitDisabled={
                    submittingPrompt ||
                    !canStartCoding ||
                    nameOpen ||
                    Boolean(promptAttachments?.blocked)
                  }
                  submitDisabledReason={submitDisabledReason}
                  onPromptChange={onPromptDraftChange}
                  onSubmitPrompt={handleSubmitPrompt}
                  errorMessages={launchErrorMessages}
                  {...(promptPlaceholder
                    ? { placeholder: promptPlaceholder }
                    : {})}
                />
              </AttachmentDropZone>
            </Stack>
          </CardContent>
        </Card>
      ) : null}
    </Stack>
  );
};
