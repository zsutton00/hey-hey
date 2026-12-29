import type { ReactNode } from "react";
import { useProjectCapabilities } from "../../hooks/auth/useProjectCapabilities";
import {
  OUTSIDE_PROJECT_ACCESS,
  ProjectAccessContext,
} from "./ProjectAccessContext";

/** Resolves the role once for everything shown for a project. */
export function ProjectAccessProvider({
  organizationId,
  projectId,
  children,
}: {
  organizationId: string | null | undefined;
  projectId: string | null | undefined;
  children: ReactNode;
}) {
  const capabilities = useProjectCapabilities(
    organizationId ?? undefined,
    projectId ?? undefined,
  );

  return (
    <ProjectAccessContext.Provider
      value={projectId ? capabilities : OUTSIDE_PROJECT_ACCESS}
    >
      {children}
    </ProjectAccessContext.Provider>
  );
}
