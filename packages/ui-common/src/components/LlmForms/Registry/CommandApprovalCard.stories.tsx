import type { Meta, StoryObj } from "@storybook/react";
import type { AgentQuestionPayload } from "../../../api";
import { CommandApprovalCard } from "./CommandApprovalCard";

const question = "Run this Test's script outside the sandbox?";
const approval = {
  reason:
    "The script starts a Claude session with its own sandbox, which macOS refuses inside this one.",
  command:
    'HEYHEY_CLI_BIN="$PWD/../app/apps/cli/src/index.tsx" pnpm test:ui -- cypress/e2e/requirement-tests/session-hook-settings.cy.ts',
  folder: "/Users/sam/code/e2e",
  approveLabel: "Run it outside the sandbox",
  declineLabel: "Don't run it",
};
const payload: AgentQuestionPayload = {
  responseType: "agent_question_v1",
  requestId: "question-1",
  sessionId: "provider-session-1",
  agentType: "claude",
  idempotencyToken: "token-1",
  questions: [
    {
      question,
      header: "Sandbox",
      multiSelect: false,
      options: [
        { label: approval.approveLabel, description: approval.reason },
        { label: approval.declineLabel, description: "Nothing runs." },
      ],
    },
  ],
  commandApproval: approval,
};

const meta: Meta<typeof CommandApprovalCard> = {
  title: "Conversation/CommandApprovalCard",
  component: CommandApprovalCard,
  args: {
    payload,
    approval,
    context: {
      conversationId: "conversation-1",
      organizationId: "org-1",
      projectId: "project-1",
      agentSessionId: "session-1",
    },
    disabled: false,
  },
};
export default meta;

type Story = StoryObj<typeof CommandApprovalCard>;

export const Asking: Story = {};

export const Answered: Story = {
  args: {
    payload: { ...payload, answers: { [question]: approval.approveLabel } },
  },
};
