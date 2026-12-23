import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectRole, type ProjectResponseDto } from "../../../api";
import { useProject } from "../../../data/hooks/useProject";
import {
  projectCapabilitiesForRole,
  useProjectCapabilities,
} from "../useProjectCapabilities";

vi.mock("../../../data/hooks/useProject", () => ({ useProject: vi.fn() }));

const stubProject = (
  currentUserRole: ProjectRole | null,
): ReturnType<typeof useProject> =>
  ({
    data:
      currentUserRole === null
        ? null
        : ({ currentUserRole } as ProjectResponseDto),
  }) as ReturnType<typeof useProject>;

describe("projectCapabilitiesForRole", () => {
  it.each([
    [
      ProjectRole.Owner,
      {
        isReadOnly: false,
        changeContent: true,
        takePartInApproval: true,
        startAgentSessions: true,
        inviteToProject: true,
        removeMember: true,
        manageSettings: true,
        manageApprovalPolicy: true,
        manageWorkItemTypes: true,
        deleteProject: true,
        viewProjectEmbeddings: true,
      },
    ],
    [
      ProjectRole.Architect,
      {
        isReadOnly: false,
        changeContent: true,
        takePartInApproval: true,
        startAgentSessions: true,
        inviteToProject: true,
        removeMember: false,
        manageSettings: true,
        manageApprovalPolicy: true,
        manageWorkItemTypes: true,
        deleteProject: false,
        viewProjectEmbeddings: false,
      },
    ],
    [
      ProjectRole.Member,
      {
        isReadOnly: false,
        changeContent: true,
        takePartInApproval: true,
        startAgentSessions: true,
        inviteToProject: false,
        removeMember: false,
        manageSettings: false,
        manageApprovalPolicy: false,
        manageWorkItemTypes: false,
        deleteProject: false,
        viewProjectEmbeddings: false,
      },
    ],
    [
      ProjectRole.Viewer,
      {
        isReadOnly: true,
        changeContent: false,
        takePartInApproval: false,
        startAgentSessions: false,
        inviteToProject: false,
        removeMember: false,
        manageSettings: false,
        manageApprovalPolicy: false,
        manageWorkItemTypes: false,
        deleteProject: false,
        viewProjectEmbeddings: false,
      },
    ],
    [
      null,
      {
        isReadOnly: false,
        changeContent: false,
        takePartInApproval: false,
        startAgentSessions: false,
        inviteToProject: false,
        removeMember: false,
        manageSettings: false,
        manageApprovalPolicy: false,
        manageWorkItemTypes: false,
        deleteProject: false,
        viewProjectEmbeddings: false,
      },
    ],
  ])("maps %s to the Role Permissions matrix", (role, expected) => {
    expect(projectCapabilitiesForRole(role)).toEqual({
      currentUserRole: role,
      ...expected,
    });
  });
});

describe("useProjectCapabilities", () => {
  beforeEach(() => {
    vi.mocked(useProject).mockReset();
  });

  it("derives capabilities from the server-reported currentUserRole", () => {
    vi.mocked(useProject).mockReturnValue(stubProject(ProjectRole.Architect));

    const { result } = renderHook(() => useProjectCapabilities("org-1", "p-1"));

    expect(useProject).toHaveBeenCalledWith("org-1", "p-1");
    expect(result.current).toEqual(
      projectCapabilitiesForRole(ProjectRole.Architect),
    );
  });

  it("grants nothing until the project has loaded", () => {
    vi.mocked(useProject).mockReturnValue(stubProject(null));

    const { result } = renderHook(() => useProjectCapabilities("org-1", "p-1"));

    expect(result.current).toEqual(projectCapabilitiesForRole(null));
  });
});
