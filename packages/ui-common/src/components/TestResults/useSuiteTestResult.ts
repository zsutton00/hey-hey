import { useApolloClient } from "@apollo/client/react";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  ReportRelatedEntityType,
  ReportType,
  WorkItemTypeMonitorItemSourceExpansionEnum,
} from "../../api";
import { reportsQueryOptions } from "../../data/collections/reports";
import {
  deriveSuiteTestResult,
  readTestReport,
  type SuiteTestResult,
} from "../../utils/testResults";
import { expandMonitorItems } from "../TaskMonitor/monitorItemSource";

export type SuiteTestResultState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; result: SuiteTestResult };

/**
 * A suite's result from the latest Test report of each of its leaf Tests. The
 * leaves are found the way a Test monitor runs a suite, so a suite's result
 * covers exactly the Tests a monitor would run for it.
 */
export const useSuiteTestResult = ({
  organizationId,
  projectId,
  suite,
}: {
  organizationId: string;
  projectId: string;
  suite: { id: string; type: string };
}): SuiteTestResultState => {
  const client = useApolloClient();
  const leaves = useQuery({
    queryKey: ["testSuiteLeaves", organizationId, projectId, suite.id],
    queryFn: () =>
      expandMonitorItems({
        client,
        scope: { organizationId, projectId },
        kind: {
          allowedNodeTypes: [suite.type],
          itemSource: {
            expansion:
              WorkItemTypeMonitorItemSourceExpansionEnum.LeafDescendants,
          },
        },
        itemIds: [suite.id],
      }),
  });
  // A suite whose children are all archived expands to itself; it has no leaves.
  const leafIds = (leaves.data ?? []).filter((id) => id !== suite.id);
  const latestReports = useQueries({
    queries: leafIds.map((leafId) =>
      reportsQueryOptions(organizationId, {
        projectId,
        entityType: ReportRelatedEntityType.Task,
        entityId: leafId,
        reportType: ReportType.TestReport,
        limit: 1,
      }),
    ),
  });

  if (leaves.isError || latestReports.some((read) => read.isError)) {
    return { status: "error" };
  }

  if (leaves.isPending || latestReports.some((read) => read.isPending)) {
    return { status: "loading" };
  }

  const latestOutcomeByLeaf = new Map(
    leafIds.flatMap((leafId, index) => {
      const latest = latestReports[index]?.data?.[0];
      const payload = latest ? readTestReport(latest) : null;
      return payload ? [[leafId, payload.outcome] as const] : [];
    }),
  );

  return {
    status: "ready",
    result: deriveSuiteTestResult(leafIds, latestOutcomeByLeaf),
  };
};
