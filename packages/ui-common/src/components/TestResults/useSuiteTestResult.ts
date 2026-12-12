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
  | {
      status: "ready";
      result: SuiteTestResult;
      /** An incomplete suite's Tests with no result, in tree order. */
      leaves: { id: string; name: string }[];
      notRunTests: { id: string; name: string }[];
    };

/**
 * A suite's leaf Tests, found the way a Test monitor runs a suite, so they are
 * exactly the Tests a monitor would run for it.
 */
export const useSuiteLeaves = ({
  organizationId,
  projectId,
  suite,
}: {
  organizationId: string;
  projectId: string;
  suite: { id: string; type: string };
}) => {
  const client = useApolloClient();
  return useQuery({
    queryKey: ["testSuiteLeaves", organizationId, projectId, suite.id],
    queryFn: async () => {
      const names = new Map<string, string>();
      const ids = await expandMonitorItems({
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
        onChild: (child) => names.set(child.id, child.name),
      });
      return { ids, names };
    },
  });
};

/**
 * A suite's result from the latest Test report of each of its leaf Tests. The
 * leaves are those of {@link useSuiteLeaves}, so a suite's result covers
 * exactly the Tests a monitor would run for it.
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
  const leaves = useSuiteLeaves({ organizationId, projectId, suite });
  // A suite whose children are all archived expands to itself; it has no leaves.
  const leafIds = (leaves.data?.ids ?? []).filter((id) => id !== suite.id);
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

  const latestOutcomeByLeaf = new Map(
    leafIds.flatMap((leafId, index) => {
      const latest = latestReports[index]?.data?.[0];
      const payload = latest ? readTestReport(latest) : null;
      return payload ? [[leafId, payload.outcome] as const] : [];
    }),
  );
  const result = deriveSuiteTestResult(leafIds, latestOutcomeByLeaf);

  const isPending =
    leaves.isPending || latestReports.some((read) => read.isPending);
  const notRunIds =
    !isPending && result.outcome === "INCOMPLETE"
      ? leafIds.filter((leafId) => !latestOutcomeByLeaf.has(leafId))
      : [];
  if (leaves.isError || latestReports.some((read) => read.isError)) {
    return { status: "error" };
  }

  if (isPending) {
    return { status: "loading" };
  }

  const notRunTests = notRunIds.flatMap((id) => {
    const name = leaves.data?.names.get(id);
    return name === undefined ? [] : [{ id, name }];
  });

  const namedLeaves = leafIds.flatMap((id) => {
    const name = leaves.data?.names.get(id);
    return name === undefined ? [] : [{ id, name }];
  });
  return { status: "ready", result, notRunTests, leaves: namedLeaves };
};
