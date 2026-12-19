import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type {
  AgentSessionServiceLocation,
  ProjectChangeCommitRequest,
} from "@hey-hey/ui-common/api";

interface NamedMachine {
  machineId: string;
  name: string;
}

/** How a commit request's machine and branch or worktree read on screen. */
export function useCommitRequestLabels(machines: readonly NamedMachine[]) {
  const { t } = useTranslation();

  const machineName = useCallback(
    (id: string | null) =>
      machines.find((machine) => machine.machineId === id)?.name ??
      t("changes.commitAgent.unknownMachine"),
    [machines, t],
  );

  const placeLabel = useCallback(
    (place: AgentSessionServiceLocation) =>
      t(
        place.kind === "WORKTREE"
          ? "changes.commitAgent.placeWorktree"
          : "changes.commitAgent.placeBranch",
        { branch: place.branch ?? t("changes.placeDetached") },
      ),
    [t],
  );

  const describeRequest = useCallback(
    (request: ProjectChangeCommitRequest) =>
      [
        machineName(request.machineId),
        request.serviceName,
        placeLabel(request.place),
      ].join(" · "),
    [machineName, placeLabel],
  );

  return { machineName, placeLabel, describeRequest };
}
