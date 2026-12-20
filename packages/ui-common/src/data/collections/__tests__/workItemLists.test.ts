import { describe, expect, it } from "vitest";
import { workItemDetailRead } from "../workItemLists";

const scope = { organizationId: "org-1", projectId: "project-1" };

describe("workItemDetailRead", () => {
  it("leaves a goal's tracked work out unless the caller asks for it", () => {
    expect(workItemDetailRead(scope, "goal-1").variables).toMatchObject({
      withTrackedEntities: false,
    });
    expect(
      workItemDetailRead(scope, "goal-1", { includeTrackedEntities: true })
        .variables,
    ).toMatchObject({ withTrackedEntities: true });
  });
});
