import React, { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import FactCheckIcon from "@mui/icons-material/FactCheck";
import { CapsuleAction } from "../CapsuleAction";
import { usePathService } from "../../../contexts/PathServiceContext";
import { StartValidationDialog } from "../../AgentSession/StartValidationDialog";
import type { ValidationScope } from "../../AgentSession/useValidationLauncher";

export interface ValidationCapsuleActionProps {
  scope: ValidationScope;
  entityId: string;
  organizationId: string;
  projectId: string;
  /** Optional task id stored on the agent session row. */
  taskId?: string;
  /** Optional plan id stored on the agent session row. */
  planId?: string;
  /** Override the action id (defaults to `validation-<scope>`). */
  actionId?: string;
  /** Override the displayed label. */
  label?: string;
  /** Override the optional session title written on creation. */
  sessionTitle?: string;
  /** When false the action does not register. Defaults to true. */
  enabled?: boolean;
  /** Relative order within the page tier; defaults to 95 (after Discuss). */
  order?: number;
}

const DEFAULT_ORDER = 95;

const defaultActionId = (scope: ValidationScope): string =>
  `validation-${scope}`;

const defaultLabel = (scope: ValidationScope): string => {
  switch (scope) {
    case "task":
      return "Validate Task";
    case "parent_task":
      return "Validate Parent Task";
    case "plan_stage":
      return "Validate Plan Stage";
  }
};

export const ValidationCapsuleAction: React.FC<
  ValidationCapsuleActionProps
> = ({
  scope,
  entityId,
  organizationId,
  projectId,
  taskId,
  planId,
  actionId,
  label,
  sessionTitle,
  enabled = true,
  order = DEFAULT_ORDER,
}) => {
  const navigate = useNavigate();
  const pathService = usePathService();
  const [starting, setStarting] = useState(false);
  const handleClick = useCallback(() => setStarting(true), []);

  if (!enabled || !organizationId || !projectId || !entityId) {
    return null;
  }

  return (
    <>
      <CapsuleAction
        id={actionId ?? defaultActionId(scope)}
        label={label ?? defaultLabel(scope)}
        icon={FactCheckIcon}
        actionGroup="page"
        tier="page"
        order={order}
        behavior="click"
        onClick={handleClick}
        title={label ?? defaultLabel(scope)}
      />
      {starting ? (
        <StartValidationDialog
          organizationId={organizationId}
          projectId={projectId}
          target={{
            scope,
            entityId,
            ...(taskId ? { taskId } : {}),
            ...(planId ? { planId } : {}),
            ...(sessionTitle ? { title: sessionTitle } : {}),
          }}
          preferredMachineId={null}
          session={null}
          onStarted={(session) => {
            setStarting(false);
            void navigate(
              pathService.agentSession({
                projectId,
                agentSessionId: session.id,
              }),
            );
          }}
          onClose={() => setStarting(false)}
        />
      ) : null}
    </>
  );
};
