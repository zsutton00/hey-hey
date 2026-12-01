import { describe, expect, it, vi } from "vitest";
import {
  isControllerActionInputs,
  messageControllerInputs as apiMessageControllerInputs,
} from "../../../../../../apps/api/src/generated/controller-action-contract";
import { LocalPromptType } from "../../../api";
import { messageControllerInputs as uiMessageControllerInputs } from "../../../generated/controller-action-inputs";
import type { AgentSessionInteractions } from "../operations/AgentOperationCoordinator";
import { submitPromptForRun } from "../runtime/hooks/usePromptRunSubmission";

const submittedData = async (includeWalkthrough: boolean | undefined) => {
  const submitMessage = vi.fn().mockResolvedValue({ state: "accepted" });

  await submitPromptForRun({
    interactions: { submitMessage } as unknown as AgentSessionInteractions,
    run: {
      runId: "33333333-3333-4333-8333-333333333333",
      providerRunId: null,
      provider: "claude",
      status: "running",
    },
    organizationId: "11111111-1111-4111-8111-111111111111",
    projectId: "22222222-2222-4222-8222-222222222222",
    conversationId: "44444444-4444-4444-8444-444444444444",
    agentSessionId: "33333333-3333-4333-8333-333333333333",
    promptDraft: "",
    startupPrompt: null,
    localPromptType: LocalPromptType.CodeReview,
    ...(includeWalkthrough !== undefined ? { includeWalkthrough } : {}),
  });

  return submitMessage.mock.calls[0]![0].intent.data;
};

describe("Review walkthrough choice", () => {
  it.each([true, false, undefined])(
    "reaches the signed trigger payload as %s",
    async (includeWalkthrough) => {
      const data = await submittedData(includeWalkthrough);

      const apiInputs = apiMessageControllerInputs(data);

      expect(isControllerActionInputs(apiInputs)).toBe(true);
      // The browser and the API derive the same authorized action.
      expect(uiMessageControllerInputs(data)).toEqual(apiInputs);
      expect(apiInputs.payload).toMatchObject({
        handlerPromptType: "code_review",
      });
      expect(
        (apiInputs.payload as { includeWalkthrough?: boolean })
          .includeWalkthrough,
      ).toBe(includeWalkthrough);
    },
  );
});
