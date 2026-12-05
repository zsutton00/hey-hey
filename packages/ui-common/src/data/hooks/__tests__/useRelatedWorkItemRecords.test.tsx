import { renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { describe, expect, it } from "vitest";
import type { ContextRelatedEntityDto } from "../../../api";
import {
  createTestGraphQLClient,
  TestGraphQLProvider,
} from "../../../test/TestGraphQLProvider";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import { refreshWorkItem } from "../../graphql/workItemCache";
import { useRelatedWorkItemRecords } from "../useRelatedWorkItemRecords";

const scope = { organizationId: "org-1", projectId: "project-1" };

const entry = (
  entityId: string,
  extra: Partial<ContextRelatedEntityDto> = {},
): ContextRelatedEntityDto => ({
  entityId,
  entityType: "TASK",
  displayName: `Context ${entityId}`,
  relationship: "mentions",
  ...extra,
});

// More linked items than one read of ids allows, plus entries that are not
// returned work items.
const linkedIds = Array.from({ length: 230 }, (_, index) => `item-${index}`);
const entries: ContextRelatedEntityDto[] = [
  ...linkedIds.map((id) => entry(id, { status: "BACKLOG" })),
  entry("item-0", { relationship: "depends-on", status: "BACKLOG" }),
  entry("feature-1", { relationship: "parent" }),
  entry("archived-1", { status: "COMPLETED" }),
  entry("doc-1", { entityType: "DESIGN_DOC" }),
];

describe("useRelatedWorkItemRecords", () => {
  it("shows each linked work item's current record and keeps the rest", async () => {
    let status = "ACTIVE";
    globalThis.mswServer.use(
      ...workItemHandlers(() =>
        [...linkedIds, "feature-1"].map((id) => ({
          id,
          name: `Record ${id}`,
          type: "BUG",
          status,
        })),
      ),
    );
    const client = createTestGraphQLClient();
    const { result } = renderHook(
      () =>
        useRelatedWorkItemRecords(
          scope.organizationId,
          scope.projectId,
          entries,
        ),
      {
        wrapper: ({ children }: PropsWithChildren) => (
          <TestGraphQLProvider client={client}>{children}</TestGraphQLProvider>
        ),
      },
    );
    const row = (id: string) =>
      result.current.filter((item) => item.entityId === id);

    await waitFor(() =>
      expect(row("item-229")[0].displayName).toBe("Record item-229"),
    );
    expect(result.current).toHaveLength(entries.length);
    expect(row("item-0").map((item) => item.relationship)).toEqual([
      "mentions",
      "depends-on",
    ]);
    expect(row("feature-1")[0].status).toBeUndefined();
    expect(row("archived-1")[0].displayName).toBe("Context archived-1");
    expect(row("doc-1")[0].displayName).toBe("Context doc-1");

    status = "COMPLETED";
    await refreshWorkItem(client, "item-5", scope);
    await waitFor(() => expect(row("item-5")[0].status).toBe("COMPLETED"));
  });
});
