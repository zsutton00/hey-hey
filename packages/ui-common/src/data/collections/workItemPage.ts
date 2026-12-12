import { MOCKUP_TYPE_KEY } from "../../components/shared/visualArtifacts";
import { DIAGRAM_TASK_TYPE } from "../../constants/taskTypes";
import {
  GetVisualChildrenDocument,
  GetWorkItemPageDocument,
  type GetVisualChildrenQuery,
  type GetVisualChildrenQueryVariables,
  type GetWorkItemPageQuery,
  type GetWorkItemPageQueryVariables,
} from "../../graphql/generated/graphql";
import type { TaskResponseDto } from "../../api";
import type { GraphQLProjectScope } from "../graphql/client";
import { toWorkItemResponse } from "../graphql/records";
import type { GraphQLReadSpec } from "../graphql/useGraphQLRead";

/** Child types shown as visual cards, in card order. */
const VISUAL_CHILD_TYPES = [MOCKUP_TYPE_KEY, DIAGRAM_TASK_TYPE];

type PageNode = GetWorkItemPageQuery["workItem"];

export type WorkItemPageParent = NonNullable<PageNode["parent"]>;

export interface WorkItemPage {
  task: TaskResponseDto;
  parent: WorkItemPageParent | null;
}

export type VisualChild = NonNullable<
  GetVisualChildrenQuery["workItem"]["children"]
>[number];

const selectPage = (data: GetWorkItemPageQuery): WorkItemPage => {
  const { parent, children: _children, ...item } = data.workItem;

  return {
    task: toWorkItemResponse(item) as TaskResponseDto,
    parent: parent ?? null,
  };
};

export const workItemPageRead = (
  scope: GraphQLProjectScope,
  workItemId: string,
): GraphQLReadSpec<
  GetWorkItemPageQuery,
  GetWorkItemPageQueryVariables,
  WorkItemPage
> => ({
  document: GetWorkItemPageDocument,
  variables: { id: workItemId, visualTypes: VISUAL_CHILD_TYPES },
  scope,
  select: selectPage,
});

/** Mockups first, then Diagrams, each in the order the server returns. */
const selectVisualChildren = (data: GetVisualChildrenQuery): VisualChild[] =>
  VISUAL_CHILD_TYPES.flatMap((type) =>
    (data.workItem.children ?? []).filter((child) => child.type === type),
  );

export const visualChildrenRead = (
  scope: GraphQLProjectScope,
  workItemId: string,
): GraphQLReadSpec<
  GetVisualChildrenQuery,
  GetVisualChildrenQueryVariables,
  VisualChild[]
> => ({
  document: GetVisualChildrenDocument,
  variables: { id: workItemId, visualTypes: VISUAL_CHILD_TYPES },
  scope,
  select: selectVisualChildren,
});
