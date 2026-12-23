import { createContext, useContext } from "react";
import type { ProjectCapabilities } from "../../hooks/auth/useProjectCapabilities";

/** The contributor rows of the Role Permissions matrix. */
export type ProjectAccess = Pick<
  ProjectCapabilities,
  "isReadOnly" | "changeContent" | "takePartInApproval" | "startAgentSessions"
>;

/** Outside a project there is no project role, so nothing is withheld. */
export const OUTSIDE_PROJECT_ACCESS: ProjectAccess = {
  isReadOnly: false,
  changeContent: true,
  takePartInApproval: true,
  startAgentSessions: true,
};

export const ProjectAccessContext = createContext<ProjectAccess>(
  OUTSIDE_PROJECT_ACCESS,
);

/**
 * What the signed-in user's role lets them change in the project on screen.
 * Hide a control its capability doesn't cover. Presentation only: the server
 * enforces the same rules.
 */
export const useProjectAccess = (): ProjectAccess =>
  useContext(ProjectAccessContext);
