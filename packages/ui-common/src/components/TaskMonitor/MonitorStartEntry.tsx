import { useApolloClient } from "@apollo/client/react";
import { Alert, Button, Link, Stack, Typography } from "@mui/material";
import PlayCircleOutlineIcon from "@mui/icons-material/PlayCircleOutline";
import { useMemo, useState } from "react";
import {
  TaskMonitorReviewMode,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type WorkItemTypeMonitorKind,
} from "../../api";
import { usePathService } from "../../contexts/PathServiceContext";
import { useWorkItems } from "../../data/hooks/useWorkItems";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import { getErrorMessage } from "../../utils/errorUtils";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import { CatalogUnavailableAlert } from "../AgentSession/RuntimeModelSelector";
import { useMachineResolution } from "../AgentSession/runtime/coding/useMachineResolution";
import { buildDefaultSurfaceSelection } from "../AgentSession/surfaceSelectionMemory";
import { useRuntimeModelCatalog } from "../AgentSession/useRuntimeModelCatalog";
import { monitorWords } from "./monitorKindDisplay";
import { expandMonitorItems, relateMonitorToItem } from "./monitorItemSource";
import { TASK_MONITOR_TYPE_KEY } from "./useMonitorKind";

export interface MonitorStartEntryProps {
  organizationId: string;
  projectId: string;
  /** The item whose page offers the entry. */
  item: { id: string; name: string; type: string };
  onCreated: (monitorId: string) => void;
}

/** The runtime every new node starts with, limited to what the kind allows. */
const defaultLaunchConfiguration = (
  kind: WorkItemTypeMonitorKind,
): TaskMonitorExecutionNodeLaunchConfiguration | null => {
  const selection = buildDefaultSurfaceSelection(undefined, kind);
  if (!selection?.reasoningEffort) {
    return null;
  }

  const [method] = kind.allowedLaunchMethods;
  return {
    ...(kind.fixedAgentMode === undefined && method ? { method } : {}),
    provider: selection.provider,
    model: selection.model,
    reasoningEffort: selection.reasoningEffort,
    ...(supportsFastMode(selection.provider, selection.model)
      ? { fastMode: selection.fastMode ?? false }
      : {}),
  };
};

function KindStartButton({
  organizationId,
  projectId,
  item,
  kind,
  onCreated,
}: MonitorStartEntryProps & { kind: WorkItemTypeMonitorKind }) {
  const words = monitorWords(kind.display);
  const client = useApolloClient();
  const machine = useMachineResolution();
  const machineId = machine.selectedMachine?.machineId ?? null;
  const source = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [organizationId, projectId, machineId],
  );
  const catalog = useRuntimeModelCatalog(source);
  const { createTask } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    { enabled: false },
  );
  const paths = usePathService();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlinkedMonitorId, setUnlinkedMonitorId] = useState<string | null>(
    null,
  );
  const launchConfiguration =
    catalog.status === "ready" ? defaultLaunchConfiguration(kind) : null;

  const create = async (): Promise<void> => {
    if (!launchConfiguration || creating) {
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const nodeIds = await expandMonitorItems({
        client,
        scope: { organizationId, projectId },
        kind,
        itemIds: [item.id],
      });
      const definition: TaskMonitorExecutionDefinition = {
        kind: kind.key,
        executionPlan: nodeIds.map((taskId) => ({
          taskId,
          dependsOnTaskIds: [],
          launchConfiguration,
        })),
        // The schema requires a Review mode; only coordinator kinds read it.
        launchPolicy: {
          terminalSupervision: { mode: TaskMonitorReviewMode.AgentDecides },
        },
        cursor: 0,
      };
      const monitor = await createTask({
        name: `${item.name} — ${words.item} monitor`,
        type: TASK_MONITOR_TYPE_KEY,
        parentTaskId: item.id,
        sections: [
          {
            key: "summary",
            content: `Runs the ${words.items} chosen from ${item.name}.`,
            order: 0,
          },
          { key: "executionDefinition", content: definition, order: 1 },
        ],
      });
      const links = await Promise.allSettled(
        // The chosen item is already the monitor's parent.
        nodeIds
          .filter((nodeId) => nodeId !== item.id)
          .map((targetNodeId) =>
            relateMonitorToItem({
              organizationId,
              projectId,
              monitorId: monitor.id,
              targetNodeId,
              reasoning: "The monitor's selected work includes this item.",
            }),
          ),
      );
      const failedLinks = links.filter((link) => link.status === "rejected");
      if (failedLinks.length > 0) {
        const reason = getErrorMessage(
          failedLinks[0].reason,
          "The link could not be saved.",
        );
        console.error("Monitor was created but items were not linked", {
          monitorId: monitor.id,
          kind: kind.key,
          failed: failedLinks.length,
          reason,
        });
        setUnlinkedMonitorId(monitor.id);
        setError(
          `The monitor was created, but ${failedLinks.length} of its ${words.items} could not be linked. ${reason}`,
        );
        return;
      }
      onCreated(monitor.id);
    } catch (cause) {
      const reason = getErrorMessage(
        cause,
        "The monitor could not be created.",
      );
      console.error("Monitor creation failed", {
        itemId: item.id,
        kind: kind.key,
        reason,
      });
      setError(reason);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Stack
      spacing={0.5}
      alignItems="flex-start"
      data-testid="monitor-start-entry"
      data-kind={kind.key}
    >
      <Button
        variant="outlined"
        size="small"
        startIcon={<PlayCircleOutlineIcon />}
        data-testid="monitor-start-entry-button"
        disabled={
          !launchConfiguration || creating || unlinkedMonitorId !== null
        }
        onClick={() => void create()}
      >
        {creating ? "Creating monitor…" : `Start ${words.item} monitor`}
      </Button>
      {machine.isReady && !machineId ? (
        <Typography variant="body2" color="text.secondary">
          Connect a machine to set up a {words.item} monitor.
        </Typography>
      ) : null}
      {catalog.status === "error" ? (
        <CatalogUnavailableAlert
          testIdPrefix="monitor-start-entry"
          error={catalog.error}
        />
      ) : null}
      {catalog.status === "ready" && !launchConfiguration ? (
        <Typography variant="body2" color="text.secondary">
          This machine has no runtime a {words.item} monitor can use.
        </Typography>
      ) : null}
      {error ? <Alert severity="error">{error}</Alert> : null}
      {unlinkedMonitorId ? (
        <Link
          href={paths.task({ projectId, taskId: unlinkedMonitorId })}
          data-testid="monitor-start-entry-open"
        >
          Open the monitor
        </Link>
      ) : null}
    </Stack>
  );
}

/**
 * The shared way to start a monitor from an item's page: one entry for every
 * declared kind that takes this type of item as its source.
 */
export function MonitorStartEntry(props: MonitorStartEntryProps) {
  const { workItemTypeDefinition } = useWorkItemTypeByKey(
    props.organizationId,
    props.projectId,
    TASK_MONITOR_TYPE_KEY,
  );
  const kinds =
    workItemTypeDefinition?.capabilities?.monitorKinds?.filter(
      (kind) =>
        kind.itemSource !== undefined &&
        kind.allowedNodeTypes.includes(props.item.type),
    ) ?? [];

  return (
    <>
      {kinds.map((kind) => (
        <KindStartButton key={kind.key} {...props} kind={kind} />
      ))}
    </>
  );
}
