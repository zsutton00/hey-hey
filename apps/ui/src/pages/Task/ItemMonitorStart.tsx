import { MonitorStartEntry } from "@hey-hey/ui-common/components";
import { WebPathService } from "@hey-hey/ui-common/services";
import { useNavigate } from "react-router-dom";

interface ItemMonitorStartProps {
  organizationId: string;
  projectId: string;
  item: { id: string; name: string; type: string };
}

/** Starts a monitor from this item's page and opens the monitor's setup. */
export function ItemMonitorStart(props: ItemMonitorStartProps) {
  const navigate = useNavigate();

  return (
    <MonitorStartEntry
      {...props}
      onCreated={(monitorId) =>
        navigate(
          WebPathService.task({
            projectId: props.projectId,
            taskId: monitorId,
          }),
        )
      }
    />
  );
}
