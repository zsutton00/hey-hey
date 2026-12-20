import { useMemo } from "react";
import {
  visualChildrenRead,
  workItemPageRead,
  type VisualChild,
} from "../collections/workItemPage";
import { useGraphQLRead } from "../graphql/useGraphQLRead";
import { useWebsocketSubscriptions } from "./useWebsocketSubscriptions";

const NO_CHILDREN: VisualChild[] = [];

/**
 * A work-item page's item, with its parent. The router and the page it picks
 * both use this, so the page is served by the router's read.
 *
 * `revalidate` asks the server again each time the caller opens the item while
 * still showing what is cached. Only the router sets it: the page mounting
 * under it must not read the same item twice.
 */
export function useWorkItemPage(
  organizationId: string,
  projectId: string,
  workItemId: string,
  options: { enabled?: boolean; revalidate?: boolean } = {},
) {
  const spec = useMemo(
    () => ({
      ...workItemPageRead({ organizationId, projectId }, workItemId),
      ...(options.revalidate
        ? { fetchPolicy: "cache-and-network" as const }
        : {}),
    }),
    [organizationId, projectId, workItemId, options.revalidate],
  );
  const enabled =
    (options.enabled ?? true) &&
    !!organizationId &&
    !!projectId &&
    !!workItemId;
  const { data, ...state } = useGraphQLRead(spec, { enabled });
  useWebsocketSubscriptions(
    { projectIds: projectId ? [projectId] : [], initiativeIds: [] },
    { enabled },
  );

  return { ...state, task: data?.task ?? null, parent: data?.parent ?? null };
}

/** An item's direct Mockup and Diagram children. */
export function useVisualChildren(
  organizationId: string,
  projectId: string,
  workItemId: string | undefined,
): VisualChild[] {
  const spec = useMemo(
    () => visualChildrenRead({ organizationId, projectId }, workItemId ?? ""),
    [organizationId, projectId, workItemId],
  );
  const enabled = !!organizationId && !!projectId && !!workItemId;
  const { data } = useGraphQLRead(spec, { enabled });
  useWebsocketSubscriptions(
    { projectIds: projectId ? [projectId] : [], initiativeIds: [] },
    { enabled },
  );

  return data ?? NO_CHILDREN;
}
