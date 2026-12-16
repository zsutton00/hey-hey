import { useCallback } from "react";
import {
  AgentSessionConfigChangesCommitV1TypeEnum,
  AgentSessionConfigChangesCommitV1VersionEnum,
  WorkflowName,
  type ChangesCommitRequest,
  type RunCreatePayloadChangesCommit,
  type ServicePlaceChoice,
} from "@hey-hey/ui-common/api";
import {
  supportsFastMode,
  useLaunchAgentSession,
  type AgentSessionLaunchBinding,
  type SurfaceSelection,
} from "@hey-hey/ui-common/components";

export interface ChangesCommitLaunchInput {
  machineId: string;
  selection: SurfaceSelection;
  request: Omit<ChangesCommitRequest, "requestId">;
  title: string;
}

export type ChangesCommitLaunchResult =
  { ok: true; requestId: string } | { ok: false; error: string };

const placeChoiceFor = (
  request: ChangesCommitLaunchInput["request"],
): ServicePlaceChoice =>
  request.place.kind === "WORKTREE" && request.place.branch
    ? {
        serviceId: request.serviceId,
        kind: "WORKTREE",
        branch: request.place.branch,
        newBranch: false,
      }
    : { serviceId: request.serviceId, kind: "MAIN_FOLDER" };

/**
 * Starts one commit agent session for one Changes page commit request. Each
 * request is its own session, so every call starts a separate launch.
 */
export function useChangesCommitLaunch(
  organizationId: string,
  projectId: string,
) {
  const launcher = useLaunchAgentSession();

  return useCallback(
    async ({
      machineId,
      selection,
      request: input,
      title,
    }: ChangesCommitLaunchInput): Promise<ChangesCommitLaunchResult> => {
      const request: ChangesCommitRequest = {
        ...input,
        requestId: crypto.randomUUID(),
      };
      const fastMode = supportsFastMode(selection.provider, selection.model)
        ? (selection.fastMode ?? false)
        : undefined;
      const binding: AgentSessionLaunchBinding = {
        organizationId,
        projectId,
        session: {
          title,
          serviceIds: [request.serviceId],
          launchServiceId: request.serviceId,
        },
        runtime: {
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoningEffort
            ? { reasoningEffort: selection.reasoningEffort }
            : {}),
          ...(fastMode === undefined ? {} : { fastMode }),
          config: {
            type: AgentSessionConfigChangesCommitV1TypeEnum.ChangesCommit,
            version: AgentSessionConfigChangesCommitV1VersionEnum.V1,
            model: selection.model,
            ...(selection.reasoningEffort
              ? { effort: selection.reasoningEffort }
              : {}),
            ...(fastMode === undefined ? {} : { fastMode }),
            request,
          },
        },
        places: { servicePlaceChoices: [placeChoiceFor(request)] },
        conversation: {
          kind: "new",
          body: { workflowType: WorkflowName.AgentSession, title },
        },
        start: {
          handlerPromptType: "changes_commit",
          payload: () =>
            ({
              promptType: "changes_commit",
              request,
            }) satisfies RunCreatePayloadChangesCommit,
        },
      };

      const started = await launcher.launch(
        { machineId, prompt: request.instructions ?? "" },
        binding,
      );
      launcher.resetLaunch();
      return started.ok
        ? { ok: true, requestId: request.requestId }
        : { ok: false, error: started.error };
    },
    [launcher, organizationId, projectId],
  );
}
