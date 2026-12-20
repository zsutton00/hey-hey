import { useEffect, useMemo } from "react";
import { EntityType, type ContextRelatedEntityDto } from "../../api";
import { GetRelatedWorkItemsDocument } from "../../graphql/generated/graphql";
import { logger } from "../../utils/logger";
import { useGraphQLRead } from "../graphql/useGraphQLRead";
import { useWebsocketSubscriptions } from "./useWebsocketSubscriptions";

/**
 * Related entries with each work item's name, status and type taken from its
 * cached record, so they match every other view of the item. The entries
 * given still decide what is related and how. One the read does not return
 * (an archived item, say) is left as it was given.
 */
export function useRelatedWorkItemRecords(
  organizationId: string,
  projectId: string,
  relatedEntities: readonly ContextRelatedEntityDto[],
): ContextRelatedEntityDto[] {
  const idKey = [
    ...new Set(
      relatedEntities
        .filter((entity) => entity.entityType === EntityType.Task)
        .map((entity) => entity.entityId),
    ),
  ]
    .sort()
    .join(",");
  const spec = useMemo(
    () => ({
      document: GetRelatedWorkItemsDocument,
      scope: { organizationId, projectId },
      variables: { ids: idKey ? idKey.split(",") : [] },
      select: (data: { workItems: WorkItemRecord[] }) => data.workItems,
    }),
    [organizationId, projectId, idKey],
  );
  const enabled = !!organizationId && !!projectId && !!idKey;
  const { data, error } = useGraphQLRead(spec, { enabled });
  useWebsocketSubscriptions(
    { projectIds: projectId ? [projectId] : [], initiativeIds: [] },
    { enabled },
  );

  useEffect(() => {
    if (error) {
      logger.warn("data_hooks", "[useRelatedWorkItemRecords] read failed", {
        projectId,
        error: error.message,
      });
    }
  }, [error, projectId]);

  return useMemo(() => {
    const records = new Map(data?.map((record) => [record.id, record]));

    return relatedEntities.map((entity) => {
      const record = records.get(entity.entityId);
      if (!record) {
        return entity;
      }

      return {
        ...entity,
        displayName: record.name,
        taskType: record.type,
        // Entries sent without a status (Features) stay without one.
        ...(entity.status ? { status: record.status } : {}),
      };
    });
  }, [data, relatedEntities]);
}

type WorkItemRecord = {
  id: string;
  name: string;
  type: string;
  status: string;
};
