import { Alert, Link, Stack } from "@mui/material";
import { AgentEdgeType } from "../../api";
import { useTranslation } from "react-i18next";
import { useWorkItem } from "../../data/hooks/useWorkItem";
import { WebPathService } from "../../services";

export function TestsCheckingProposalTarget({
  organizationId,
  projectId,
  targetId,
}: {
  organizationId: string;
  projectId: string;
  targetId: string;
}) {
  const { t } = useTranslation();
  const { workItem } = useWorkItem(organizationId, "task", targetId, {
    projectId,
    includeEdges: true,
    edgeTypes: [AgentEdgeType.Checks],
  });
  const edges =
    workItem?.edges?.filter(
      (edge) =>
        edge.type === AgentEdgeType.Checks && edge.targetNodeId === targetId,
    ) ?? [];
  if (!edges.length) {
    return null;
  }
  return (
    <Alert severity="info">
      <Stack>
        {t("testRun.testsCheckingThis")}
        {edges.map((edge) => (
          <Link
            key={edge.id}
            href={WebPathService.task({ projectId, taskId: edge.sourceNodeId })}
          >
            {edge.sourceNodeName || t("testRun.openTest")}
          </Link>
        ))}
      </Stack>
    </Alert>
  );
}
