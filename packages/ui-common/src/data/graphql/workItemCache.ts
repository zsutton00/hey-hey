import type { ApolloClient, ObservableQuery, Reference } from "@apollo/client";
import {
  WorkItemFieldsFragmentDoc,
  type WorkItemFieldsFragment,
} from "../../graphql/generated/graphql";
import type { WorkItemResponseDto } from "../collections/workItems";
import { activeReads, holdsEntity, isObject, variableOf } from "./activeReads";
import {
  getGraphQLClients,
  getProjectGraphQLClient,
  type GraphQLProjectScope,
} from "./client";
import { toWorkItemResponse } from "./records";

/**
 * Keeps work items in the GraphQL cache current. A change either refetches
 * the active reads that show work items, or removes the item from the cache.
 * Nothing here builds a record: a work item enters the cache only through a
 * read of the server, so every view of it shows what the server returned.
 */

/** Reads of one work item, by id. */
const DETAIL_READS: ReadonlySet<string> = new Set([
  "GetWorkItem",
  "GetPlanTaskMonitorPage",
]);

/** Reads of the work items under one root; their members change with the tree. */
const GRAPH_READS: ReadonlySet<string> = new Set(["GetWorkItemGraph"]);

/** Reads whose membership a change to any work item can alter. */
const MEMBERSHIP_READS: ReadonlySet<string> = new Set([
  "GetWorkItems",
  "GetTasksPage",
  "GetActivityWorkItems",
  "GetWorkItemHierarchy",
  "GetAllWorkItemReferences",
  "GetWorkItemReferencePage",
  "GetDesignCoverage",
  // A page's item carries its parent, children and child counts.
  "GetWorkItemPage",
  "GetVisualChildren",
  "GetFeatureChildCounts",
  "GetRelatedWorkItems",
  "GetRelatedFeatures",
]);

const ALL_WORK_ITEM_READS: ReadonlySet<string> = new Set([
  ...DETAIL_READS,
  ...GRAPH_READS,
  ...MEMBERSHIP_READS,
]);

/** Root fields behind the membership reads. */
const MEMBERSHIP_FIELDS = [
  "workItems",
  "workItemHierarchy",
  "allWorkItemReferences",
  "workItemReferences",
] as const;

/**
 * Fields of a cached work item that depend on other work items, so a change to
 * any one of them can make the answer stale.
 */
const RELATIONSHIP_FIELDS = [
  "graph",
  "children",
  "linkedItems",
  "nearestFeature",
  "parent",
] as const;

/** Reads that select a work item's links, or answers derived from them. */
const LINK_READS: ReadonlySet<string> = new Set([
  "GetWorkItem",
  "GetWorkItems",
  "GetWorkItemHierarchy",
  "GetWorkItemGraph",
  "GetGoalTrackedEntities",
  "GetTasksPage",
  "GetDesignCoverage",
  "GetRelatedFeatures",
  "GetModeAvailability",
]);

/** Fields of a work item that its own links answer. */
const LINK_FIELDS = [
  "edges",
  "linkedItems",
  "trackedEntities",
  "trackedWorkSummary",
] as const;

/**
 * Fields an update event can name that change only what an item shows, not
 * which lists, trees or pages hold it, with the cached fields that show them.
 * Status, type and parent are absent: they move items between views.
 */
const ORDINARY_EDIT_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["name", ["name"]],
  ["priority", ["priority"]],
  ["dueDate", ["dueDate"]],
  ["assigneeId", ["assigneeId"]],
  ["tag", ["tag"]],
  ["description", ["sections"]],
  ["acceptanceCriteria", ["sections"]],
  ["requirements", ["sections"]],
  ["sections", ["sections"]],
]);

/**
 * Whether an update event names every field it changed, and all of them are
 * ordinary edits. An event that omits its fields, or lists fewer than it
 * counts, may hide a move, so it is not one.
 */
export function isOrdinaryEdit(
  changedFields: readonly string[] | undefined,
  totalFieldsChanged: number | undefined,
): changedFields is readonly string[] {
  return (
    changedFields !== undefined &&
    changedFields.length > 0 &&
    totalFieldsChanged === changedFields.length &&
    changedFields.every((field) => ORDINARY_EDIT_FIELDS.has(field))
  );
}

/**
 * Whether a `workItems` list is sorted or paged. Every edit moves an item's
 * updatedAt and a rename moves it by name, so such a list can gain, lose or
 * reorder items it never held. Reference pages are always sorted and paged.
 */
const isOrderedWorkItemList = (args: unknown): boolean =>
  isObject(args) && (args.sort != null || args.page != null);

const isOrderedRead = (query: ObservableQuery): boolean =>
  query.queryName === "GetWorkItemReferencePage" ||
  (query.queryName === "GetWorkItems" &&
    isOrderedWorkItemList(query.variables));

/** The arguments Apollo stored a root field under, e.g. `workItems({...})`. */
const storedArgs = (storeFieldName: string): unknown => {
  const start = storeFieldName.indexOf("(");

  return start === -1 ? {} : JSON.parse(storeFieldName.slice(start + 1, -1));
};

const refetch = (query: ObservableQuery) => query.refetch().catch(() => null);

const clientFor = (client: ApolloClient, scope?: GraphQLProjectScope) =>
  scope ? getProjectGraphQLClient(client, scope) : client;

const projectsOf = (client: ApolloClient, scope?: GraphQLProjectScope) =>
  scope ? [clientFor(client, scope)] : [...getGraphQLClients(client)];

/**
 * Drops the cached answers that a change to work items makes stale, without
 * telling mounted views: they ask the server again right after, so they never
 * show a gap. Reads no view is showing keep nothing to go stale, and the next
 * view that mounts asks the server instead of the cache.
 *
 * A graph is the answer to "which items sit under this root", which no single
 * work-item record holds, so graphs and the other relationship fields are
 * dropped with the membership reads rather than found by the items they already
 * contain.
 */
function dropStaleAnswers(
  projects: readonly ApolloClient[],
  taskId?: string,
): void {
  for (const { cache } of projects) {
    for (const fieldName of MEMBERSHIP_FIELDS) {
      cache.evict({ id: "ROOT_QUERY", fieldName, broadcast: false });
    }
    if (taskId) {
      cache.evict({
        id: "ROOT_QUERY",
        fieldName: "workItem",
        args: { id: taskId },
        broadcast: false,
      });
    }
    const stored = cache.extract();
    for (const key of isObject(stored) ? Object.keys(stored) : []) {
      if (key.startsWith("WorkItem:")) {
        for (const fieldName of RELATIONSHIP_FIELDS) {
          cache.evict({ id: key, fieldName, broadcast: false });
        }
      }
    }
  }
}

/**
 * A work item changed. Its own reads ask the server again, and so do every
 * list, hierarchy, graph and reference list: a status or parent change can
 * move it between them, and the event does not say which. Without a scope,
 * every project the client holds is refreshed.
 */
export async function refreshWorkItem(
  client: ApolloClient,
  taskId: string,
  scope?: GraphQLProjectScope,
): Promise<void> {
  const project = clientFor(client, scope);
  const detailReads = activeReads(project, DETAIL_READS).filter(
    (query) => variableOf(query, "id") === taskId,
  );
  const sharedReads = activeReads(
    project,
    new Set([...GRAPH_READS, ...MEMBERSHIP_READS]),
  );

  dropStaleAnswers(projectsOf(client, scope), taskId);
  await Promise.all([...detailReads, ...sharedReads].map(refetch));
}

/**
 * A work item had an ordinary edit, such as a rename, so no list, tree or page
 * gained or lost it. The shown reads that hold it ask the server again, and so
 * do sorted or paged lists; every other page keeps its cached answer.
 *
 * Cached answers no view is showing must not keep the old values: the item's
 * edited fields are dropped, as are reference lists holding it and ordered
 * lists, so a view that mounts later reads them from the server.
 */
export async function refreshEditedWorkItem(
  client: ApolloClient,
  taskId: string,
  changedFields: readonly string[],
  scope?: GraphQLProjectScope,
): Promise<void> {
  const reads = activeReads(
    clientFor(client, scope),
    ALL_WORK_ITEM_READS,
  ).filter(
    (query) =>
      isOrderedRead(query) ||
      variableOf(query, "id") === taskId ||
      holdsEntity(query.getCurrentResult().data, taskId),
  );
  const editedFields = new Set([
    "updatedAt",
    ...changedFields.flatMap((field) => ORDINARY_EDIT_FIELDS.get(field) ?? []),
  ]);

  for (const { cache } of projectsOf(client, scope)) {
    const id = cache.identify({ __typename: "WorkItem", id: taskId });
    for (const fieldName of editedFields) {
      cache.evict({ id, fieldName, broadcast: false });
    }
    cache.modify({
      id: "ROOT_QUERY",
      broadcast: false,
      fields: {
        workItems: (value, { storeFieldName, DELETE }) =>
          isOrderedWorkItemList(storedArgs(storeFieldName)) ? DELETE : value,
        workItemReferences: (_value, { DELETE }) => DELETE,
        allWorkItemReferences: (
          members: readonly Reference[],
          { readField, DELETE },
        ) =>
          members.some((member) => readField("id", member) === taskId)
            ? DELETE
            : members,
      },
    });
  }

  await Promise.all(reads.map(refetch));
}

/** A work item was created, or its membership in project lists changed. */
export async function refreshWorkItemLists(
  client: ApolloClient,
  scope?: GraphQLProjectScope,
): Promise<void> {
  const reads = activeReads(
    clientFor(client, scope),
    new Set([...GRAPH_READS, ...MEMBERSHIP_READS]),
  );

  dropStaleAnswers(projectsOf(client, scope));
  await Promise.all(reads.map(refetch));
}

/**
 * A work item was deleted: it leaves every list, detail, hierarchy and graph
 * view of it, and the reads that listed it ask the server again.
 */
export async function evictWorkItem(
  client: ApolloClient,
  taskId: string,
  scope?: GraphQLProjectScope,
): Promise<void> {
  for (const { cache } of projectsOf(client, scope)) {
    for (const __typename of ["WorkItem", "WorkItemReference"]) {
      const id = cache.identify({ __typename, id: taskId });
      if (id) {
        cache.evict({ id });
      }
    }
    cache.gc();
  }

  await refreshWorkItemLists(client, scope);
}

function isRelatedToEndpoint(
  relatedTo: unknown,
  endpointIds: readonly string[],
): boolean {
  return (
    isObject(relatedTo) && endpointIds.some((id) => relatedTo.entityId === id)
  );
}

/**
 * A link between two items was created, changed or removed. The endpoints'
 * cached link answers are dropped, and the shown reads that hold either
 * endpoint and select links ask the server again. A graph answers for a whole
 * root rather than for one member, so cached graphs are dropped too.
 */
export async function refreshLinkedItemReads(
  client: ApolloClient,
  endpointIds: readonly string[],
  scope?: GraphQLProjectScope,
): Promise<void> {
  const reads = activeReads(clientFor(client, scope), LINK_READS).filter(
    (query) => {
      const shown = query.getCurrentResult().data;
      return (
        isRelatedToEndpoint(variableOf(query, "relatedTo"), endpointIds) ||
        endpointIds.some((id) => holdsEntity(shown, id))
      );
    },
  );

  for (const { cache } of projectsOf(client, scope)) {
    // Apollo stores each workItems argument set as a separate root field.
    cache.modify({
      id: "ROOT_QUERY",
      broadcast: false,
      fields: {
        workItems(value, { storeFieldName, DELETE }) {
          if (!storeFieldName.startsWith("workItems(")) {
            return value;
          }

          const { relatedTo } = JSON.parse(
            storeFieldName.slice("workItems(".length, -1),
          );
          return isRelatedToEndpoint(relatedTo, endpointIds) ? DELETE : value;
        },
      },
    });
    for (const id of endpointIds) {
      const cacheId = cache.identify({ __typename: "WorkItem", id });
      for (const fieldName of LINK_FIELDS) {
        cache.evict({ id: cacheId, fieldName, broadcast: false });
      }
    }
    const stored = cache.extract();
    for (const key of isObject(stored) ? Object.keys(stored) : []) {
      if (key.startsWith("WorkItem:")) {
        cache.evict({ id: key, fieldName: "graph", broadcast: false });
      }
    }
  }

  await Promise.all(reads.map(refetch));
}

/** After a reconnect, events may have been missed: every shown read asks again. */
export async function refreshShownWorkItemReads(
  client: ApolloClient,
  scope?: GraphQLProjectScope,
): Promise<void> {
  const reads = activeReads(clientFor(client, scope), ALL_WORK_ITEM_READS);

  dropStaleAnswers(projectsOf(client, scope));
  await Promise.all(reads.map(refetch));
}

/**
 * A work item the cache already holds, for callers that need the record
 * before a write (for example to describe a delete). Absent until a read of
 * the server has returned it.
 */
export function readCachedWorkItem(
  client: ApolloClient,
  scope: GraphQLProjectScope,
  taskId: string,
): WorkItemResponseDto | null {
  const project = getProjectGraphQLClient(client, scope);
  const node: WorkItemFieldsFragment | null = project.cache.readFragment({
    id: project.cache.identify({ __typename: "WorkItem", id: taskId }),
    fragment: WorkItemFieldsFragmentDoc,
  });

  return node ? toWorkItemResponse(node) : null;
}
