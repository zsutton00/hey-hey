import { useApolloClient } from "@apollo/client/react";
import { useQueries } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  WorkItemStatusMeaningKind,
  type ChangeWalkthroughFlowStep,
} from "../../../api";
import {
  fetchWorkItemList,
  type WorkItemListParams,
} from "../../../data/collections/workItemLists";
import { log } from "../../../utils/logger";

const LIST_ID_LIMIT = 200;

/** Resolves saved choices against the current catalog and fulfillment links. */
export function useWalkthroughContextLinks(
  organizationId: string,
  projectId: string,
  step: ChangeWalkthroughFlowStep,
) {
  const client = useApolloClient();
  const designIds = [
    ...new Set(step.designRefs?.map(({ workItemId }) => workItemId)),
  ];
  const taskIds = [
    ...new Set(step.recentTaskRefs?.map(({ workItemId }) => workItemId)),
  ];
  const elementIds = [
    ...new Set(
      step.diagramElementRefs?.map(({ diagramElementId }) => diagramElementId),
    ),
  ];
  const scope = { organizationId, projectId };

  const designReads: WorkItemListParams[] = [];
  for (let offset = 0; offset < designIds.length; offset += LIST_ID_LIMIT) {
    const ids = designIds.slice(offset, offset + LIST_ID_LIMIT);
    designReads.push({ taskIds: ids, limit: ids.length });
  }
  const historyReads: WorkItemListParams[] =
    taskIds.length === 0
      ? []
      : elementIds.map((relatedEntityId) => ({
          relatedEntityId,
          relatedEntityType: AgentEdgeEndpointEntityType.Task,
          edgeTypes: [AgentEdgeType.FulfilledBy],
          includeSamePart: true,
          taskIds,
          taskType: "STANDARD",
          statusMeaning: WorkItemStatusMeaningKind.Completed,
          limit: taskIds.length,
        }));

  const requests = [...designReads, ...historyReads];
  const records = useQueries({
    queries: requests.map((options) => ({
      queryKey: [
        "walkthrough-context-links",
        organizationId,
        projectId,
        options,
      ],
      queryFn: () =>
        fetchWorkItemList(client, scope, {
          ...options,
          includeTrackedEntities: false,
        }),
    })),
  });

  const failures = records.flatMap(({ error }, index) =>
    error
      ? [
          {
            elementId: requests[index]?.relatedEntityId,
            taskIds: requests[index]?.taskIds,
            cause: error.message,
          },
        ]
      : [],
  );
  const failureKey = JSON.stringify(failures);
  useEffect(() => {
    if (failureKey !== "[]") {
      log.warn("data_hooks", "Walkthrough context links could not be read", {
        projectId,
        failures: failureKey,
      });
    }
  }, [failureKey, projectId]);

  const liveRecords = (reads: typeof records) =>
    new Map(
      reads
        .flatMap(({ data, error }) => (error ? [] : (data ?? [])))
        .filter(
          ({ archivedAt, status }) =>
            archivedAt == null && status !== "ARCHIVED",
        )
        .map((item) => [item.id, item]),
    );
  const designRecords = liveRecords(records.slice(0, designReads.length));
  const taskRecords = liveRecords(records.slice(designReads.length));

  return {
    designs: designIds.flatMap((id) => {
      const item = designRecords.get(id);
      return item?.type === "DIAGRAM" || item?.type === "mockup" ? [item] : [];
    }),
    tasks: taskIds.flatMap((id) => {
      const item = taskRecords.get(id);
      return item?.type === "STANDARD" ? [item] : [];
    }),
  };
}
