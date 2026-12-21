import { z } from 'zod';
import { MachineEffectHttpMethod } from '@hey-hey/contracts/api/models';
import { MachineEffectProofSigner } from '../../../auth/machine-effect-proof';
import type { KeyPairStore } from '../../../credentials';
import type { PlatformAuth } from '../../../server/platform-auth-context';

const guidanceEffectResponseSchema = z
  .object({ data: z.object({ messageId: z.string().uuid() }).passthrough() })
  .passthrough();

export interface TaskMonitorGuidanceTarget {
  readonly taskMonitorId: string;
  readonly agentSessionId: string;
  readonly authorityCommandId?: string | null | undefined;
}

/**
 * Sends one monitor message into a node's own session as a signed machine effect. The platform
 * records it under the effect id, so a resend with the same id delivers the message once.
 */
export class TaskMonitorGuidanceEffect {
  private readonly baseUrl: string;

  public constructor(
    apiBaseUrl: string,
    private readonly fetchImpl: typeof fetch,
    private readonly keyPairStore: KeyPairStore,
  ) {
    this.baseUrl = apiBaseUrl.replace(/\/$/u, '');
  }

  public async send(
    auth: PlatformAuth,
    target: TaskMonitorGuidanceTarget,
    conversationId: string,
    guidance: string,
    effectId: string,
  ): Promise<string> {
    const machineId = await this.keyPairStore.loadCurrentMachineId();
    if (!machineId) {
      throw new Error('Task Monitor guidance requires the current paired machine.');
    }
    if (!target.authorityCommandId) {
      throw new Error('Task Monitor guidance is missing its admitted START command identity.');
    }

    const route =
      `/organizations/${encodeURIComponent(auth.organizationId)}` +
      `/projects/${encodeURIComponent(auth.projectId)}` +
      `/machines/${encodeURIComponent(machineId)}` +
      `/task-monitors/${encodeURIComponent(target.taskMonitorId)}` +
      `/commands/${encodeURIComponent(target.authorityCommandId)}` +
      `/agent-sessions/${encodeURIComponent(target.agentSessionId)}` +
      `/conversations/${encodeURIComponent(conversationId)}/guidance-effects`;
    const payload = { guidance } as const;
    const signed = await new MachineEffectProofSigner(this.keyPairStore).sign({
      operationId: 'submitTaskMonitorGuidanceEffect',
      method: MachineEffectHttpMethod.Post,
      path: new URL(`${this.baseUrl}${route}`).pathname,
      payload,
      organizationId: auth.organizationId,
      effectId,
    });
    const response = await this.fetchImpl(`${this.baseUrl}${route}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signed.machineCredential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...payload, proof: signed.proof }),
    });
    if (!response.ok) {
      throw new Error(
        `Task Monitor guidance effect failed with status ${String(response.status)}.`,
      );
    }

    const responseBody: unknown = await response.json();
    return guidanceEffectResponseSchema.parse(responseBody).data.messageId;
  }
}
