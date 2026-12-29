import { useApolloClient } from "@apollo/client/react";
import AddIcon from "@mui/icons-material/Add";
import { Alert, Button, Stack } from "@mui/material";
import pluralize from "pluralize";
import { useCallback, useState } from "react";
import {
  WorkItemTypeLifecycleStatus,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type WorkItemTypeMonitorKind,
} from "../../api";
import { useWorkItemTypes } from "../../data/hooks/useWorkItemTypes";
import { getErrorMessage } from "../../utils/errorUtils";
import {
  useRuntimeModelCatalog,
  type RuntimeModelCatalogSource,
} from "../AgentSession/useRuntimeModelCatalog";
import { listEfforts, listModels } from "../AgentSession/capabilityCatalog";
import { useOptionalActionsCapsule } from "../ActionsCapsule/ActionsCapsuleContext";
import { useCapsuleScreenButton } from "../ActionsCapsule/useCapsuleScreenButton";
import { WorkItemReferencePickerDialog } from "../SmarterTextAreaCard/slashCommands/WorkItemReferencePickerDialog";
import { normalizeFastMode } from "./taskMonitorRuntimeSelection";
import { expandMonitorItems } from "./monitorItemSource";
import { defaultLaunchMethod } from "./taskMonitorLaunchDefaults";

/**
 * A new item copies the current item's runtime, but starts with the default
 * method rather than the current item's.
 */
const launchSeed = (
  kind: WorkItemTypeMonitorKind,
  definition: TaskMonitorExecutionDefinition,
): TaskMonitorExecutionNodeLaunchConfiguration | undefined => {
  const method = defaultLaunchMethod(kind);
  const configured =
    definition.executionPlan[definition.cursor]?.launchConfiguration;
  if (
    configured &&
    (kind.fixedAgentMode === undefined || configured.method === undefined) &&
    kind.allowedRuntimeProviders.includes(configured.provider) &&
    kind.allowedReasoningEfforts.includes(configured.reasoningEffort)
  ) {
    return method ? { ...configured, method } : configured;
  }

  if (method === undefined && kind.fixedAgentMode === undefined) {
    return undefined;
  }
  for (const provider of kind.allowedRuntimeProviders) {
    for (const { id: model } of listModels(provider)) {
      const reasoningEffort = listEfforts(provider, model).find((effort) =>
        kind.allowedReasoningEfforts.includes(effort),
      );
      if (reasoningEffort) {
        return normalizeFastMode({
          ...(method === undefined ? {} : { method }),
          provider,
          model,
          reasoningEffort,
        });
      }
    }
  }
  return undefined;
};

/** One Action Capsule button that opens the picker for an item type. */
const AddItemCapsuleButton = ({
  typeKey,
  typeName,
  disabled,
  onPick,
}: {
  typeKey: string;
  typeName: string;
  disabled: boolean;
  onPick: (typeKey: string) => void;
}) => {
  const plural = pluralize(typeName);
  const handleClick = useCallback(() => onPick(typeKey), [onPick, typeKey]);
  useCapsuleScreenButton({
    key: `task-monitor-add-item:${typeKey}`,
    label: plural,
    icon: AddIcon,
    accessibleName: `Add ${plural}`,
    tooltip: `Add ${plural} to this monitor`,
    disabled,
    onClick: handleClick,
  });
  return null;
};

export const TaskMonitorAddItems = ({
  organizationId,
  projectId,
  kind,
  definition,
  disabled,
  catalogSource,
  onAppend,
}: {
  organizationId: string;
  projectId: string;
  kind: WorkItemTypeMonitorKind;
  definition: TaskMonitorExecutionDefinition;
  disabled: boolean;
  catalogSource: RuntimeModelCatalogSource | null;
  onAppend: (
    taskId: string,
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<void>;
}) => {
  useRuntimeModelCatalog(catalogSource);
  const { workItemTypes } = useWorkItemTypes(organizationId, {
    projectId,
    status: WorkItemTypeLifecycleStatus.Active,
  });
  const options = workItemTypes.filter((type) =>
    kind.allowedNodeTypes.includes(type.definition.key),
  );
  const [selectedType, setSelectedType] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const client = useApolloClient();
  const inCapsule = useOptionalActionsCapsule() !== null;
  const openPicker = useCallback((typeKey: string) => {
    setSelectedType(typeKey);
  }, []);
  const selected = options.find((type) => type.definition.key === selectedType);
  const configuration = launchSeed(kind, definition);
  const existingIds = new Set([
    ...definition.executionPlan.map((node) => node.taskId),
    ...(definition.excludedTasks ?? []).map((entry) => entry.taskId),
  ]);

  /** Appends the chosen item's nodes one at a time, in order, skipping repeats. */
  const addItem = async (
    itemId: string,
    launchConfiguration: TaskMonitorExecutionNodeLaunchConfiguration,
  ): Promise<void> => {
    setAdding(true);
    let taskId = itemId;
    try {
      const nodeIds = await expandMonitorItems({
        client,
        scope: { organizationId, projectId },
        kind,
        itemIds: [itemId],
      });
      for (const nodeId of nodeIds.filter((id) => !existingIds.has(id))) {
        taskId = nodeId;
        await onAppend(nodeId, launchConfiguration);
      }
    } catch (cause) {
      const message = getErrorMessage(cause, "Unable to add this item.");
      console.error("Task Monitor item addition failed", {
        taskId,
        cause,
      });
      setError(message);
    } finally {
      setAdding(false);
    }
  };

  return (
    <Stack
      spacing={1}
      sx={{ px: inCapsule ? 0 : 2, py: inCapsule ? 0 : 1 }}
      data-testid="task-monitor-add-items"
    >
      {inCapsule
        ? options.map(({ definition: type }) => (
            <AddItemCapsuleButton
              key={type.key}
              typeKey={type.key}
              typeName={type.name}
              disabled={disabled || adding}
              onPick={openPicker}
            />
          ))
        : null}
      <Stack direction="row" flexWrap="wrap" gap={1}>
        {(inCapsule ? [] : options).map(({ definition: type }) => (
          <Button
            key={type.key}
            data-testid="task-monitor-add-item-type"
            data-item-type={type.key}
            disabled={disabled || adding}
            onClick={() => setSelectedType(type.key)}
          >
            Add {pluralize(type.name)}
          </Button>
        ))}
      </Stack>
      {error && <Alert severity="error">{error}</Alert>}
      {selected && (
        <WorkItemReferencePickerDialog
          organizationId={organizationId}
          projectId={projectId}
          definition={selected.definition}
          effectiveSource={selected.effectiveSource}
          excludedIds={existingIds}
          onClose={() => setSelectedType(null)}
          onSelect={(item) => {
            setSelectedType(null);
            setError(null);
            if (existingIds.has(item.id)) {
              return;
            }
            if (!configuration) {
              setError(
                catalogSource
                  ? "No available runtime matches this monitor kind."
                  : "Choose a machine to configure the first item.",
              );
              return;
            }
            void addItem(item.id, configuration);
          }}
        />
      )}
    </Stack>
  );
};
