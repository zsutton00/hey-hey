import { Alert, Button, Link, Stack, Typography } from "@mui/material";
import PlayCircleOutlineIcon from "@mui/icons-material/PlayCircleOutline";
import type { WorkItemTypeMonitorKind } from "../../api";
import { usePathService } from "../../contexts/PathServiceContext";
import { CatalogUnavailableAlert } from "../AgentSession/RuntimeModelSelector";
import { monitorWords } from "./monitorKindDisplay";
import {
  useItemMonitorKinds,
  useMonitorStart,
  type MonitorStartItem,
} from "./useMonitorStart";
import { useProjectAccess } from "../ProjectAccess";

export interface MonitorStartEntryProps {
  organizationId: string;
  projectId: string;
  /** The item whose page offers the entry. */
  item: MonitorStartItem;
  onCreated: (monitorId: string) => void;
}

function KindStartButton({
  organizationId,
  projectId,
  item,
  kind,
  onCreated,
}: MonitorStartEntryProps & { kind: WorkItemTypeMonitorKind }) {
  const paths = usePathService();
  const monitorStart = useMonitorStart({
    organizationId,
    projectId,
    item,
    kind,
    onCreated,
  });
  const { creating, error, unlinkedMonitorId, catalog, noMachine, noRuntime } =
    monitorStart;
  const words = monitorWords(kind.display);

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
        disabled={!monitorStart.canStart}
        onClick={() => void monitorStart.start()}
      >
        {creating ? "Creating monitor…" : `Start ${words.item} monitor`}
      </Button>
      {noMachine ? (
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
      {noRuntime ? (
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
  const { startAgentSessions } = useProjectAccess();
  const kinds = useItemMonitorKinds(
    props.organizationId,
    props.projectId,
    props.item.type,
  );

  if (!startAgentSessions) {
    return null;
  }

  return (
    <>
      {kinds.map((kind) => (
        <KindStartButton key={kind.key} {...props} kind={kind} />
      ))}
    </>
  );
}
