import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { ExplorerWorkItemQueryProps } from "./ExplorerWorkItemQuery";
import type { ExplorerWorkItemQueryState } from "./ExplorerWorkItemQuery";
import { ExplorerTestPageQuery } from "./ExplorerTestPageQuery";
import {
  isSamePageReport,
  mergeTestPages,
  type TestPages,
} from "./explorerTestPages";

/**
 * Reads every Test in the project, page after page, so a suite and all of its
 * children reach the tree however many Tests were created after it.
 */
export const ExplorerTestQuery: React.FC<ExplorerWorkItemQueryProps> = ({
  organizationId,
  projectId,
  definition,
  enabled,
  onStateChange,
}) => {
  const [pages, setPages] = useState<TestPages>({});

  const handlePage = useCallback(
    (page: number, state: ExplorerWorkItemQueryState) => {
      setPages((previous) => {
        const known = previous[page];

        return known && isSamePageReport(known, state)
          ? previous
          : { ...previous, [page]: state };
      });
    },
    [],
  );

  const merged = useMemo(() => mergeTestPages(pages), [pages]);

  useEffect(() => {
    onStateChange(definition.key, merged);
  }, [definition.key, merged, onStateChange]);

  return (
    <ExplorerTestPageQuery
      organizationId={organizationId}
      projectId={projectId}
      typeKey={definition.key}
      enabled={enabled}
      page={1}
      onPage={handlePage}
    />
  );
};
