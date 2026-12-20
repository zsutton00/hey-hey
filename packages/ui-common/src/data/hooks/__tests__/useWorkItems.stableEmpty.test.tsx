import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FakeWorkItemServer } from "../../../test/workItemGraphQL";
import { useWorkItems } from "../useWorkItems";

describe("useWorkItems without any work items", () => {
  it("keeps one empty list across renders while the read is pending and after it settles", async () => {
    const server = new FakeWorkItemServer([]);

    const { result, rerender } = renderHook(
      () =>
        useWorkItems("org-1", "task", "project-1", undefined, {
          taskType: "TEST",
          websocketsEnabled: false,
        }),
      { wrapper: server.wrapper },
    );

    const pending = result.current.workItems;
    rerender();
    expect(result.current.workItems).toBe(pending);

    // isReady is a fetched read without an error: a successful empty response.
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.error).toBeNull();
    expect(server.received("GetWorkItems")).toHaveLength(1);
    const settled = result.current.workItems;
    rerender();
    rerender();

    expect(settled).toEqual([]);
    expect(result.current.workItems).toBe(settled);
  });
});
