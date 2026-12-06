import { describe, expect, it } from "vitest";
import {
  SESSION_METHOD_GROUP_LISTINGS,
  SESSION_METHOD_REGISTRY,
  buildDefaultStartupSessionPayload,
  buildTaskEntity,
  getHandlerDispatch,
  listCompatibleSessionMethods,
  listDiscussSessionMethods,
  listSessionMethods,
} from "./sessionMethodRegistry";

describe("session method work-item compatibility", () => {
  const existingMethods = Object.keys(SESSION_METHOD_REGISTRY);

  it.each(["STANDARD", "BUG"])(
    "preserves the full existing catalog for %s",
    (workItemTypeKey) => {
      expect(listCompatibleSessionMethods(workItemTypeKey)).toEqual(
        existingMethods,
      );
    },
  );

  it("offers only Design for a Feature", () => {
    expect(listCompatibleSessionMethods("FEATURE")).toEqual(["design"]);
  });

  it("lists Design in its own group, dispatched to the System Design agent", () => {
    const listing = SESSION_METHOD_GROUP_LISTINGS.find(
      ({ group }) => group === "design",
    );
    expect(listing?.methods).toEqual(["design"]);
    expect(SESSION_METHOD_GROUP_LISTINGS.map(({ group }) => group)).toEqual([
      "work",
      "design",
      "debug",
      "split",
    ]);

    const { dispatch } = SESSION_METHOD_REGISTRY.design;
    expect(dispatch.kind).toBe("handler");
    if (dispatch.kind !== "handler") return;
    expect(dispatch.handlerPromptType).toBe("system_design");
    expect(
      dispatch.buildPayload({
        entity: { entityType: "PROJECT", entityId: "project-1" },
        userMessage: "Check the onboarding screens",
      }),
    ).toEqual({
      entity: { entityType: "PROJECT", entityId: "project-1" },
      promptType: "system_design",
      userMessage: "Check the onboarding screens",
    });
  });

  it("offers Debug alone in its group", () => {
    const listing = SESSION_METHOD_GROUP_LISTINGS.find(
      ({ group }) => group === "debug",
    );
    expect(listing?.methods).toEqual(["debug"]);
  });

  it("fails closed for a type no method declares", () => {
    expect(listCompatibleSessionMethods("EVAL")).toEqual([]);
  });

  it("lists the complete catalog for sessions without a work item", () => {
    expect(listSessionMethods()).toEqual(existingMethods);
  });
});

describe("modes offered in Discuss", () => {
  it.each(["PROJECT", "TASK"])("offers only Design for a %s", (subject) => {
    expect(listDiscussSessionMethods(subject)).toEqual(["design"]);
  });

  it.each(["SERVICE", "DESIGN_DOC", "EXTERNAL_RECORD"])(
    "offers nothing for a %s",
    (subject) => {
      expect(listDiscussSessionMethods(subject)).toEqual([]);
    },
  );

  it("never offers a workflow-driven mode, since Discuss can only start handlers", () => {
    for (const method of listSessionMethods()) {
      if (!SESSION_METHOD_REGISTRY[method].discussSubjects.length) continue;
      expect(getHandlerDispatch(method)).not.toBeNull();
    }
    expect(getHandlerDispatch("plan")).toBeNull();
  });
});

describe("start-run payload identity", () => {
  const entity = buildTaskEntity({ taskId: "job-application-1" });

  it("identifies the focal work item by its TASK entity reference only", () => {
    expect(buildTaskEntity({ taskId: " job-application-1 " })).toEqual({
      entityType: "TASK",
      entityId: "job-application-1",
    });
    expect(() => buildTaskEntity({ taskId: " " })).toThrow(
      "A task-scoped Run requires a task id.",
    );
  });

  it("never emits copied task-shaped startup input from any handler arm", () => {
    for (const config of Object.values(SESSION_METHOD_REGISTRY)) {
      if (config.dispatch.kind !== "handler") continue;
      const payload = config.dispatch.buildPayload({ entity, userMessage: "" });
      expect(payload).toMatchObject({
        entity: { entityType: "TASK", entityId: "job-application-1" },
      });
      expect(payload).not.toHaveProperty("startupInput");
    }
    expect(
      buildDefaultStartupSessionPayload({ entity, userMessage: "" }),
    ).not.toHaveProperty("startupInput");
  });
});
