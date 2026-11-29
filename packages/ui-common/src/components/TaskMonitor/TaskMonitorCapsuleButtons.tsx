import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import { useCallback } from "react";
import { useOptionalActionsCapsule } from "../ActionsCapsule/ActionsCapsuleContext";
import { useCapsuleScreenButton } from "../ActionsCapsule/useCapsuleScreenButton";
import { TaskMonitorIcon } from "../../utils/icons/TaskMonitor";
import type {
  TaskMonitorCapsuleStatus,
  TaskMonitorLifecycleCommand,
  TaskMonitorLifecycleControl,
} from "./taskMonitorWorkspaceState";

export const taskMonitorCapsuleKey = (monitorId: string): string =>
  `task-monitor:${monitorId}`;

interface LifecycleButtonProps {
  monitorId: string;
  lifecycle: TaskMonitorLifecycleControl;
  onCommand: (command: TaskMonitorLifecycleCommand) => void;
}

function LifecycleButton({
  monitorId,
  lifecycle,
  onCommand,
}: LifecycleButtonProps) {
  const { command } = lifecycle;
  const handleClick = useCallback(
    () => onCommand(command),
    [onCommand, command],
  );
  useCapsuleScreenButton({
    key: `task-monitor-lifecycle:${monitorId}`,
    label: lifecycle.label,
    icon: lifecycle.command === "PAUSE" ? PauseIcon : PlayArrowIcon,
    accessibleName: lifecycle.label,
    tooltip: lifecycle.disabledReason ?? `${lifecycle.label} the Task Monitor`,
    disabled: !lifecycle.enabled,
    pending: lifecycle.pending,
    keepMenuOpen: true,
    onClick: handleClick,
  });
  return null;
}

interface MonitorButtonProps {
  monitorId: string;
  name: string;
  capsule: TaskMonitorCapsuleStatus;
  onOpen: () => void;
}

function MonitorButton({
  monitorId,
  name,
  capsule,
  onOpen,
}: MonitorButtonProps) {
  useCapsuleScreenButton({
    key: taskMonitorCapsuleKey(monitorId),
    label: "Monitor",
    icon: TaskMonitorIcon,
    tooltip: `${name}: ${capsule.summary} Click to open.`,
    accessibleName: `${name}: ${capsule.summary} Open Task Monitor`,
    status: { state: capsule.state, text: capsule.text },
    onClick: onOpen,
  });
  return null;
}

export interface TaskMonitorCapsuleButtonsProps {
  monitorId: string;
  name: string;
  lifecycle: TaskMonitorLifecycleControl | null;
  capsule: TaskMonitorCapsuleStatus | null;
  onCommand: (command: TaskMonitorLifecycleCommand) => void;
  onOpenMonitor: () => void;
}

/** The monitor's Action Capsule buttons; nothing outside a capsule. Pass stable callbacks. */
export function TaskMonitorCapsuleButtons({
  monitorId,
  name,
  lifecycle,
  capsule,
  onCommand,
  onOpenMonitor,
}: TaskMonitorCapsuleButtonsProps) {
  const actionsCapsule = useOptionalActionsCapsule();
  if (!actionsCapsule) {
    return null;
  }

  return (
    <>
      {lifecycle ? (
        <LifecycleButton
          monitorId={monitorId}
          lifecycle={lifecycle}
          onCommand={onCommand}
        />
      ) : null}
      {capsule ? (
        <MonitorButton
          monitorId={monitorId}
          name={name}
          capsule={capsule}
          onOpen={onOpenMonitor}
        />
      ) : null}
    </>
  );
}
