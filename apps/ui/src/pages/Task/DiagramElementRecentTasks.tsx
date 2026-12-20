import { Stack, Link, Typography } from "@mui/material";
import { Link as RouterLink } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { WebPathService } from "@hey-hey/ui-common/services";
import type { TaskResponseDto } from "@hey-hey/contracts/api";

export function DiagramElementRecentTasks({
  projectId,
  tasks,
}: {
  projectId: string;
  tasks: readonly Pick<TaskResponseDto, "id" | "name">[];
}) {
  const { t } = useTranslation();

  if (tasks.length === 0) {
    return null;
  }

  return (
    <Stack spacing={0.5} data-testid="diagram-element-recent-tasks">
      <Typography variant="overline" color="text.secondary">
        {t("changeWalkthrough.recentTasks")}
      </Typography>
      {tasks.map(({ id, name }) => (
        <Link
          key={id}
          variant="body2"
          component={RouterLink}
          to={WebPathService.task({ projectId, taskId: id })}
          data-testid="diagram-element-recent-task"
        >
          {name}
        </Link>
      ))}
    </Stack>
  );
}
