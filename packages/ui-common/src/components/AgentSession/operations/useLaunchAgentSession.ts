import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useContext, useMemo, useRef } from "react";
import { agentSessionQueryOptions } from "../../../data/collections/agentSessions";
import { useCreateAgentSession } from "../../../data/hooks/useCreateAgentSession";
import { useCreateAgentSessionConversation } from "../../../data/hooks/useCreateAgentSessionConversation";
import { log } from "../../../utils/logger";
import { updateAgentSessionRecord } from "../runtime/coding/update-agent-session-record";
import { submitMachinePingViaPlatform } from "../runtime/hooks/submitMachinePingViaPlatform";
import type { AgentOperationId } from "./AgentOperationCoordinator";
import {
  AgentOperationContext,
  defaultAgentOperationCoordinator,
} from "./AgentOperationProvider";
import {
  launchAgentSession,
  newAgentSessionLaunchAttempt,
  reconcileLaunchForRetry,
  type AgentSessionLaunchAttempt,
  type AgentSessionLaunchBinding,
  type AgentSessionLaunchRequest,
  type AgentSessionLaunchResult,
} from "./launchAgentSession";
import { useAgentSessionInteractionAccessResolver } from "./useAgentSessionInteractionAccess";

export interface UseLaunchAgentSessionResult {
  /**
   * Starts the agent session on the chosen machine with the first prompt.
   * Calling it again for the same launch follows the same session, Conversation
   * and operation; a recorded outcome is returned instead of starting again.
   * Pass `current` when the binding was rebuilt for this very invocation.
   */
  launch: (
    request: AgentSessionLaunchRequest,
    current?: AgentSessionLaunchBinding,
  ) => Promise<AgentSessionLaunchResult>;
  /**
   * Readies an explicit user retry after confirming with the platform what
   * became of the last start. Null means the next `launch` may start again on
   * the prepared session; otherwise the result is the answer to the retry.
   */
  prepareRetry: () => Promise<AgentSessionLaunchResult | null>;
  /**
   * Begins a new operation after the user explicitly retries a terminal
   * outcome. The prepared session and Conversation are kept.
   */
  retryAfterTerminalOutcome: () => void;
  /** Starts a separate session on the next launch. */
  resetLaunch: () => void;
}

export const useLaunchAgentSession = (
  binding?: AgentSessionLaunchBinding,
): UseLaunchAgentSessionResult => {
  const accessResolver = useAgentSessionInteractionAccessResolver();
  const coordinator =
    useContext(AgentOperationContext) ?? defaultAgentOperationCoordinator;
  const queryClient = useQueryClient();
  const { mutate: createSession } = useCreateAgentSession();
  const { mutate: createConversation } = useCreateAgentSessionConversation();
  const attemptRef = useRef<AgentSessionLaunchAttempt | null>(null);

  const dependencies = useMemo(
    () => ({
      getAccess: accessResolver.getAccess,
      pingMachine: submitMachinePingViaPlatform,
      createSession,
      bindMachine: updateAgentSessionRecord,
      createConversation,
      readSession: (input: {
        organizationId: string;
        projectId: string;
        agentSessionId: string;
      }) =>
        queryClient.fetchQuery({
          ...agentSessionQueryOptions(
            input.organizationId,
            input.projectId,
            input.agentSessionId,
          ),
          staleTime: 0,
        }),
      reconcileStart: (operationId: string) =>
        coordinator.reconcile(operationId as AgentOperationId),
    }),
    [
      accessResolver.getAccess,
      coordinator,
      createSession,
      createConversation,
      queryClient,
    ],
  );

  const launch = useCallback(
    (
      request: AgentSessionLaunchRequest,
      current: AgentSessionLaunchBinding | undefined = binding,
    ) => {
      if (!current) {
        throw new Error("A launch needs a binding.");
      }
      attemptRef.current ??= newAgentSessionLaunchAttempt(request.session);
      const attempt = attemptRef.current;
      return launchAgentSession(dependencies, current, request, attempt).then(
        async (result) => {
          if (result.ok) {
            // The cached copy predates the start, and the session page would
            // open it as not started.
            await dependencies
              .readSession({
                organizationId: current.organizationId,
                projectId: current.projectId,
                agentSessionId: result.session.id,
              })
              .catch((error: unknown) => {
                log.warn("api", "agent_launch.session_read_failed", {
                  agentSessionId: result.session.id,
                  error: error instanceof Error ? error.message : String(error),
                });
              });
          }
          return result;
        },
      );
    },
    [dependencies, binding],
  );

  const retryAfterTerminalOutcome = useCallback(() => {
    const previous = attemptRef.current;
    if (!previous || previous.inFlight) {
      return;
    }
    attemptRef.current = {
      ...newAgentSessionLaunchAttempt(),
      session: previous.session,
      conversationId: previous.conversationId,
      boundMachineId: previous.boundMachineId,
      savedConfig: previous.savedConfig,
    };
  }, []);

  const prepareRetry = useCallback(async () => {
    const attempt = attemptRef.current;
    if (!attempt?.outcome) {
      return null;
    }
    const answer = await reconcileLaunchForRetry(dependencies, attempt);
    if (!answer) {
      retryAfterTerminalOutcome();
    }
    return answer;
  }, [dependencies, retryAfterTerminalOutcome]);

  const resetLaunch = useCallback(() => {
    if (!attemptRef.current?.inFlight) {
      attemptRef.current = null;
    }
  }, []);

  return { launch, prepareRetry, retryAfterTerminalOutcome, resetLaunch };
};
