import { Link, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import type { ChangeWalkthroughFlowStep } from "../../../api";
import { usePreviewHost } from "../../../contexts/PreviewHostContext";
import { WebPathService } from "../../../services/webPathService";
import { createOpenItemEntity } from "../../../types/openItems";
import { useWalkthroughContextLinks } from "./useWalkthroughContextLinks";

export function WalkthroughContextLinks({
  organizationId,
  projectId,
  step,
}: {
  organizationId: string;
  projectId: string;
  step: ChangeWalkthroughFlowStep;
}) {
  const { t } = useTranslation();
  const previewHost = usePreviewHost();
  const { designs, tasks } = useWalkthroughContextLinks(
    organizationId,
    projectId,
    step,
  );

  if (designs.length === 0 && tasks.length === 0) {
    return null;
  }

  return (
    <Stack spacing={1} data-testid="walkthrough-context-links">
      {designs.length > 0 ? (
        <Stack spacing={0.25} data-testid="walkthrough-design-links">
          <Typography variant="caption" color="text.secondary">
            {t("changeWalkthrough.designs")}
          </Typography>
          {designs.map(({ id, type, name }) => (
            <Link
              key={id}
              component="button"
              variant="body2"
              sx={{ alignSelf: "flex-start", textAlign: "left" }}
              data-testid="walkthrough-design-link"
              onClick={() =>
                previewHost.openPreview({
                  ...createOpenItemEntity("task", id),
                  presentation: "content",
                  visual: type === "DIAGRAM" ? "diagram" : "mockup",
                  title: name,
                })
              }
            >
              {t(
                type === "DIAGRAM"
                  ? "changeWalkthrough.diagram"
                  : "changeWalkthrough.mockup",
              )}{" "}
              · {name}
            </Link>
          ))}
        </Stack>
      ) : null}
      {tasks.length > 0 ? (
        <Stack spacing={0.25} data-testid="walkthrough-recent-tasks">
          <Typography variant="caption" color="text.secondary">
            {t("changeWalkthrough.recentTasks")}
          </Typography>
          {tasks.map(({ id, name }) => (
            <Link
              key={id}
              variant="body2"
              href={WebPathService.task({ projectId, taskId: id })}
              data-testid="walkthrough-recent-task"
            >
              {name}
            </Link>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
}
