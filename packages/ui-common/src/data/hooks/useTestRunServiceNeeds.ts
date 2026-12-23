import { useApolloClient } from "@apollo/client/react";
import { useCallback } from "react";
import { AgentEdgeType, type AgentEdgeResponseDto } from "../../api";
import { agentEdgesClient } from "../../clients/serviceClients";
import { logger } from "../../utils/logger";
import { readFeatureRequirementsSection } from "../../utils/featureRequirementsSection";
import {
  isRequirementCitation,
  readTestRequirementCitations,
} from "../../utils/testItem";
import { fetchWorkItem, fetchWorkItemList } from "../collections/workItemLists";
import type { WorkItemResponseDto } from "../collections/workItems";
import type { GraphQLProjectScope } from "../graphql/client";

const TASK_IDS_LIMIT = 200;
const EDGE_PAGE_SIZE = 100;

/** Services a Test run is likely to need. */
export interface TestRunServiceNeeds {
  /** Services linked to the Test or to the tasks that fulfil the requirements it cites. */
  underTest: string[];
  /** Services recorded as testing them. */
  testerIds: string[];
}

type ApolloClient = ReturnType<typeof useApolloClient>;

const requirementsOf = (item: WorkItemResponseDto) =>
  item.sections?.find((section) => section.key === "requirements")
    ?.materializedMarkdown;

const listItems = async (
  client: ApolloClient,
  scope: GraphQLProjectScope,
  taskIds: string[],
  include: { includeSectionKeys?: string[]; includeServiceRelations?: boolean },
): Promise<WorkItemResponseDto[]> => {
  const items: WorkItemResponseDto[] = [];
  for (let start = 0; start < taskIds.length; start += TASK_IDS_LIMIT) {
    const batch = taskIds.slice(start, start + TASK_IDS_LIMIT);
    items.push(
      ...(await fetchWorkItemList(client, scope, {
        taskIds: batch,
        limit: batch.length,
        ...include,
      })),
    );
  }
  return items;
};

const readTesters = async (
  scope: GraphQLProjectScope,
  serviceId: string,
): Promise<string[]> => {
  const edges: AgentEdgeResponseDto[] = [];
  for (let page = 0; ; page += 1) {
    const response = await agentEdgesClient.listAgentEdges({
      ...scope,
      sourceNodeId: serviceId,
      type: AgentEdgeType.TestedBy,
      page,
      size: EDGE_PAGE_SIZE,
    });
    const data = response.data.data;
    edges.push(...(data.content ?? []));
    if (page + 1 >= (data.page?.totalPages ?? 0)) {
      return edges.map((edge) => edge.targetNodeId);
    }
  }
};

const readNeeds = async (
  client: ApolloClient,
  scope: GraphQLProjectScope,
  testId: string,
): Promise<TestRunServiceNeeds> => {
  const test = await fetchWorkItem(client, scope, testId, {
    includeServiceRelations: true,
  });
  const checked = readTestRequirementCitations(requirementsOf(test));
  if (checked.status === "invalid") {
    throw new Error("The Test's checked items could not be read.");
  }

  const requirements = checked.citations.filter(isRequirementCitation);
  const cited = new Set(requirements.map((entry) => entry.requirementId));
  const featureIds = [...new Set(requirements.map((entry) => entry.featureId))];
  const features = await listItems(client, scope, featureIds, {
    includeSectionKeys: ["requirements"],
  });
  const fulfillingIds = new Set<string>();
  for (const feature of features) {
    const section = readFeatureRequirementsSection(requirementsOf(feature));
    if (section.status === "invalid") {
      throw new Error(
        `The requirements of Feature ${feature.id} could not be read.`,
      );
    }
    const records = section.status === "absent" ? [] : section.records;
    for (const record of records.filter(({ id }) => cited.has(id))) {
      for (const { entityId } of record.fulfilledBy) {
        fulfillingIds.add(entityId);
      }
    }
  }

  const fulfilling = await listItems(client, scope, [...fulfillingIds], {
    includeServiceRelations: true,
  });
  const underTest = [
    ...new Set(
      [test, ...fulfilling].flatMap((item) =>
        (item.serviceRelations ?? []).map(({ serviceId }) => serviceId),
      ),
    ),
  ];
  const testerIds = (
    await Promise.all(
      underTest.map((serviceId) => readTesters(scope, serviceId)),
    )
  ).flat();
  return { underTest, testerIds };
};

/**
 * Reads, when a Test run starts, which Services the Test checks and what tests
 * them: the Services of the Test and of the tasks that fulfil the requirements
 * it cites, and their recorded tested-by relationships. Resolves to null when
 * they cannot be read; the run then gets only the Services linked to the Test.
 */
export function useTestRunServiceNeedsReader() {
  const client = useApolloClient();
  return useCallback(
    async (
      scope: GraphQLProjectScope,
      testId: string,
    ): Promise<TestRunServiceNeeds | null> => {
      try {
        return await readNeeds(client, scope, testId);
      } catch (error) {
        logger.warn("data_hooks", "test_run.services.unreadable", {
          testId,
          reason: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
    [client],
  );
}
