import { useWorkItems } from "@hey-hey/ui-common/data";
import React, { useEffect } from "react";
import type { ExplorerWorkItemQueryState } from "./ExplorerWorkItemQuery";
import { TEST_PAGE_SIZE } from "./explorerTestPages";

interface ExplorerTestPageQueryProps {
  organizationId: string;
  projectId: string;
  typeKey: string;
  enabled: boolean;
  page: number;
  onPage: (page: number, state: ExplorerWorkItemQueryState) => void;
}

/**
 * Reads one page of the project's Tests, oldest first with ties by id, and
 * mounts the next page's read only when this one came back full.
 */
export const ExplorerTestPageQuery: React.FC<ExplorerTestPageQueryProps> = ({
  organizationId,
  projectId,
  typeKey,
  enabled,
  page,
  onPage,
}) => {
  const { workItems, isLoading, error } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    {
      enabled,
      taskType: typeKey,
      page,
      limit: TEST_PAGE_SIZE,
      sortBy: "createdAt",
      sortDir: "asc",
      websocketsEnabled: false,
    },
  );

  // A page is reported once its read has settled, never while it is pending.
  useEffect(() => {
    if (isLoading) {
      return;
    }
    onPage(page, { workItems, isLoading: false, error });
  }, [error, isLoading, onPage, page, workItems]);

  const mayHaveMore =
    enabled && !isLoading && !error && workItems.length >= TEST_PAGE_SIZE;

  return mayHaveMore ? (
    <ExplorerTestPageQuery
      organizationId={organizationId}
      projectId={projectId}
      typeKey={typeKey}
      enabled={enabled}
      page={page + 1}
      onPage={onPage}
    />
  ) : null;
};
