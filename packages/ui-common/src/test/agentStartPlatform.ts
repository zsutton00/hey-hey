import { http, HttpResponse } from "msw";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  type AgentSessionDto,
  type ConversationStartRunRequestDto,
  type CreateAgentSessionDto,
  type MachineDto,
  type UpdateAgentSessionDto,
} from "../api";

export const readyMachine = (
  machineId: string,
  overrides: Partial<MachineDto> = {},
): MachineDto => ({
  machineId,
  name: `Computer ${machineId}`,
  pairedAt: "2026-12-01T00:00:00Z",
  active: true,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness: MachineExecutionReadinessState.Ready,
  currentControllerCredentialId: null,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
  ...overrides,
});

type StoredSession = Pick<AgentSessionDto, "id"> & Partial<AgentSessionDto>;

/**
 * The platform an agent session starts through, at the network boundary. Like
 * the real one, it refuses to authorize a start until the session is saved on
 * the chosen computer, and a session leaves NOT_STARTED only when it starts.
 */
export const installAgentStartPlatform = () => {
  const platform = {
    machines: [readyMachine("laptop")] as MachineDto[],
    reachable: true,
    sessions: new Map<string, StoredSession>(),
    created: [] as CreateAgentSessionDto[],
    updates: [] as UpdateAgentSessionDto[],
    starts: [] as ConversationStartRunRequestDto[],
    messages: [] as Record<string, unknown>[],
  };
  const project = "*/organizations/:organizationId/projects/:projectId";
  const stored = (id: unknown) => platform.sessions.get(String(id));
  const missing = () =>
    HttpResponse.json({ message: "Not found" }, { status: 404 });

  globalThis.mswServer.use(
    http.get("*/machines", () =>
      HttpResponse.json({ data: { machines: platform.machines } }),
    ),
    http.post("*/machines/:machineId/ping", () =>
      HttpResponse.json({ data: { acknowledged: platform.reachable } }),
    ),
    http.post(`${project}/agent-sessions`, async ({ request }) => {
      const dto = (await request.json()) as CreateAgentSessionDto;
      platform.created.push(dto);
      const session = {
        ...dto,
        id: `started-session-${platform.created.length}`,
        status: "NOT_STARTED",
        machineId: null,
        conversationId: null,
      } as StoredSession;
      platform.sessions.set(session.id, session);
      return HttpResponse.json({ data: session });
    }),
    http.get(`${project}/agent-sessions/:id`, ({ params }) => {
      const session = stored(params.id);
      return session ? HttpResponse.json({ data: session }) : missing();
    }),
    http.patch(`${project}/agent-sessions/:id`, async ({ params, request }) => {
      const session = stored(params.id);
      if (!session) {
        return missing();
      }
      const dto = (await request.json()) as UpdateAgentSessionDto;
      platform.updates.push(dto);
      Object.assign(session, dto);
      return HttpResponse.json({ data: session });
    }),
    http.post(`${project}/agent-sessions/:id/conversation`, ({ params }) => {
      const session = stored(params.id);
      if (!session) {
        return missing();
      }
      const conversationId = `conversation-of-${session.id}`;
      Object.assign(session, { conversationId });
      return HttpResponse.json({
        data: { agentSession: session, conversation: { id: conversationId } },
      });
    }),
    http.post(
      `${project}/controller-authorizations/resolve`,
      async ({ request }) => {
        const { machineId, action } = (await request.json()) as {
          machineId: string;
          action: { targetId: string };
        };
        if (stored(action.targetId)?.machineId !== machineId) {
          return HttpResponse.json(
            { code: "TARGET_MISMATCH", message: "Forbidden" },
            { status: 403 },
          );
        }
        return HttpResponse.json({
          data: {
            outcome: "ACTIVE_GRANT",
            authorization: { kind: "bounded_grant", grantId: "grant-1" },
          },
        });
      },
    ),
    http.post(
      `${project}/conversations/:conversationId/start-run`,
      async ({ request }) => {
        const start = (await request.json()) as ConversationStartRunRequestDto;
        platform.starts.push(start);
        Object.assign(stored(start.agentSessionId) ?? {}, {
          status: "IN_PROGRESS",
        });
        return HttpResponse.json({
          data: {
            operationId: start.operationId,
            operationFingerprint: start.operationFingerprint,
            operationState: "SUCCEEDED",
            dispatched: true,
            triggerMessageId: "trigger-1",
          },
        });
      },
    ),
    http.post(`${project}/agent-sessions/current-state\\:batch`, () =>
      HttpResponse.json({ data: { items: [] } }),
    ),
    http.post(`${project}/messages`, async ({ request }) => {
      const message = (await request.json()) as Record<string, unknown>;
      platform.messages.push(message);
      return HttpResponse.json({ data: { id: "message-1" } });
    }),
  );

  return platform;
};
