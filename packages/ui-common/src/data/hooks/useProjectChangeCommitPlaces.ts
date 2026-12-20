import { queryOptions } from "@tanstack/react-query";
import { useMemo } from "react";
import { unifiedApiClient } from "../../clients/serviceClients";
import { useDataLayerQuery } from "../query/useDataLayerQuery";
import { dataLayerQueryPolicy } from "../query/queryPolicy";

import { useServices } from "./useServices";
import { readServicePlaces } from "../../components/AgentSession/runtime/hooks/readServicePlaces";
import type {
  MachineDto,
  ProjectChangeCommitPlace,
  AgentSessionServiceLocation,
  CliReadServicePlacesEntry,
} from "../../api";
import chunk from "lodash/chunk.js";

const placeKeyOf = (serviceId: string, place: AgentSessionServiceLocation) =>
  [serviceId, place.kind, place.branch ?? "", place.worktreePath ?? ""].join(
    "|",
  );

export function useProjectChangeCommitPlaces(params: {
  organizationId: string;
  projectId: string;
  machine: MachineDto | null;
}) {
  const { organizationId, projectId, machine } = params;
  const machineId = machine?.machineId;
  const services = useServices(organizationId, { projectId, status: "ACTIVE" });
  const ids = services.services.map((service) => service.id);
  const checkouts = useDataLayerQuery(
    queryOptions({
      ...dataLayerQueryPolicy,
      queryKey: ["commit-checkouts", organizationId, projectId, machineId, ids],
      queryFn: async () => {
        if (!machine) {
          throw new Error("A machine is required.");
        }
        const entries = new Map<string, CliReadServicePlacesEntry>();
        // CliReadServicePlacesServiceIds accepts up to 20 Services per read.
        for (const serviceIds of chunk(ids, 20)) {
          const batch = await readServicePlaces({
            organizationId,
            projectId,
            machine,
            serviceIds,
          });
          for (const [id, entry] of batch) {
            entries.set(id, entry);
          }
        }
        return entries;
      },
    }),
    { enabled: !!machine && ids.length > 0, refetchOnMount: true },
  );
  const options = useMemo(
    () =>
      queryOptions({
        ...dataLayerQueryPolicy,
        queryKey: [
          "reports",
          organizationId,
          "commit-places",
          projectId,
          machineId,
        ],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          if (!machineId) {
            throw new Error("A machine is required.");
          }
          const response = await unifiedApiClient.listProjectChangeCommitPlaces(
            { organizationId, projectId, machineId },
            { signal },
          );
          return response.data.data;
        },
      }),
    [organizationId, projectId, machineId],
  );
  const query = useDataLayerQuery(options, {
    enabled: !!organizationId && !!projectId && !!machineId,
    refetchOnMount: true,
  });
  const counts = query.result.data?.places;
  const inventory = checkouts.result.data;
  const placeOptions = useMemo(() => {
    const options: ProjectChangeCommitPlace[] = [];
    if (!inventory) {
      return options;
    }

    const hints = new Map(
      counts?.map((row) => [placeKeyOf(row.serviceId, row.place), row]),
    );
    for (const { id: serviceId, name: serviceName } of services.services) {
      const entry = inventory.get(serviceId);
      if (entry?.status !== "ok") {
        continue;
      }

      const addPlace = (place: AgentSessionServiceLocation) => {
        if (!place.branch) {
          return;
        }
        const hint = hints.get(placeKeyOf(serviceId, place));
        options.push({
          serviceId,
          serviceName,
          place,
          uncommittedRecordCount: hint?.uncommittedRecordCount ?? 0,
          sessionCount: hint?.sessionCount ?? 0,
        });
      };
      addPlace({ kind: "MAIN_FOLDER", branch: entry.mainFolder.branch });
      for (const { branch, worktreePath } of entry.worktrees) {
        addPlace({ kind: "WORKTREE", branch, worktreePath });
      }
    }
    return options;
  }, [services.services, inventory, counts]);
  return {
    places: placeOptions,
    hasCounts: !!counts,
    error: services.error || checkouts.result.error,
    isLoading: services.isLoading || checkouts.result.isLoading,
  };
}
