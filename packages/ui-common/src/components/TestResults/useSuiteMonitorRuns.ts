import { useApolloClient } from "@apollo/client/react";
import type { ApolloClient } from "@apollo/client";
import { useQuery } from "@tanstack/react-query";
import { AgentEdgeType, WorkStatus } from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import {
  getProjectGraphQLClient,
  type GraphQLProjectScope,
} from "../../data/graphql/client";
import { edgeTypeName, toWorkItemResponse } from "../../data/graphql/records";
import { GetSuiteMonitorRunsDocument } from "../../graphql/generated/graphql";
import { logger } from "../../utils/logger";
import { parseTaskMonitorExecutionDefinition } from "../TaskMonitor/taskMonitorSchema";

const TASK_MONITOR_TYPE = "TASK_MONITOR";
const EXECUTION_DEFINITION_SECTION = "executionDefinition";

/** The most Tests one read asks the server for. */
const LEAF_READ_SIZE = 500;

const createdMillis = (monitor: WorkItemResponseDto): number =>
  monitor.createdAt === undefined ? 0 : new Date(monitor.createdAt).getTime();

/** True when the monitor started a session for any of the Tests. */
const ranAnyTest = (
  monitor: WorkItemResponseDto,
  testIds: ReadonlySet<string>,
): boolean => {
  const content = monitor.sections?.find(
    (section) => section.key === EXECUTION_DEFINITION_SECTION,
  )?.materializedMarkdown;
  if (!content) {
    return false;
  }

  try {
    return parseTaskMonitorExecutionDefinition(content).executionPlan.some(
      (node) => testIds.has(node.taskId) && !!node.agentSessionId,
    );
  } catch (cause) {
    logger.warn("data_hooks", "[useSuiteMonitorRuns] unreadable monitor", {
      monitorId: monitor.id,
      cause: cause instanceof Error ? cause.message : String(cause),
    });
    return false;
  }
};

const fetchSuiteMonitorRuns = async (
  client: ApolloClient,
  scope: GraphQLProjectScope,
  suiteId: string,
  leafIds: readonly string[],
): Promise<WorkItemResponseDto[]> => {
  const testIds = new Set(leafIds);
  const unstarted = new Map<string, WorkItemResponseDto>();
  const candidates = new Map<string, WorkItemResponseDto>();

  for (
    let from = 0;
    from === 0 || from < leafIds.length;
    from += LEAF_READ_SIZE
  ) {
    const { data } = await getProjectGraphQLClient(client, scope).query({
      query: GetSuiteMonitorRunsDocument,
      variables: {
        suiteId,
        leafIds: leafIds.slice(from, from + LEAF_READ_SIZE),
        linkTypes: [edgeTypeName(AgentEdgeType.RelatedTo)],
        monitorTypes: [TASK_MONITOR_TYPE],
      },
      context: scope,
      fetchPolicy: "network-only",
    });
    if (!data) {
      throw new Error("The suite's monitor runs could not be read.");
    }

    for (const monitor of data.suite.children ?? []) {
      unstarted.set(monitor.id, toWorkItemResponse(monitor));
    }
    for (const leaf of data.leaves) {
      const linked = leaf.linkedItems;
      if (linked?.truncated) {
        // Authored links are never capped, so this means the read is unsound.
        throw new Error(`Links of Test ${leaf.id} were cut short.`);
      }
      for (const monitor of [
        ...(leaf.children ?? []),
        ...(linked?.items ?? []),
      ]) {
        candidates.set(monitor.id, toWorkItemResponse(monitor));
      }
    }
  }

  const covering = [...candidates.values()].filter((monitor) =>
    ranAnyTest(monitor, testIds),
  );
  const runs = new Map(
    [...unstarted.values(), ...covering].map((monitor) => [
      monitor.id,
      monitor,
    ]),
  );

  return [...runs.values()]
    .filter((monitor) => monitor.status !== WorkStatus.Archived)
    .sort((a, b) => createdMillis(b) - createdMillis(a));
};

/**
 * The Test monitors that covered a suite, newest first: every monitor that
 * started a session for any Test now in the suite, whichever item it was
 * started from, plus the monitors set up from the suite itself, so one not yet
 * started can be found again.
 */
export const useSuiteMonitorRuns = ({
  organizationId,
  projectId,
  suiteId,
  leafIds,
}: {
  organizationId: string;
  projectId: string;
  suiteId: string;
  /** The suite's Tests; empty until they are known. */
  leafIds: readonly string[] | undefined;
}) => {
  const client = useApolloClient();

  return useQuery({
    queryKey: ["suiteMonitorRuns", organizationId, projectId, suiteId, leafIds],
    queryFn: () =>
      fetchSuiteMonitorRuns(
        client,
        { organizationId, projectId },
        suiteId,
        leafIds ?? [],
      ),
    enabled: leafIds !== undefined,
  });
};
