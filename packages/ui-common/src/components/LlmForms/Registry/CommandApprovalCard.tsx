import CheckIcon from "@mui/icons-material/Check";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import { Box, Typography } from "@mui/material";
import type { AgentCommandApproval, AgentQuestionPayload } from "../../../api";
import {
  ConversationCard,
  ConversationCardSection,
} from "../../Conversation/Card";
import { SolidAlert } from "../../Conversation/Card/SolidAlert";
import { useProjectAccess } from "../../ProjectAccess";
import type { FieldComponentProps } from "./types";
import { useAnswerAgentQuestion } from "./useAnswerAgentQuestion";

interface CommandApprovalCardProps {
  payload: AgentQuestionPayload;
  approval: AgentCommandApproval;
  context: FieldComponentProps["context"];
  disabled: boolean;
}

/** Asks whether to run one command: a click on either button is the answer. */
export const CommandApprovalCard: React.FC<CommandApprovalCardProps> = ({
  payload,
  approval,
  context,
  disabled,
}) => {
  const { startAgentSessions } = useProjectAccess();
  const { answers, isSending, error, send } = useAnswerAgentQuestion(
    payload,
    context,
  );
  const question = payload.questions[0]?.question ?? "";
  const choice = answers?.[question];

  const action = (label: string) => ({
    label,
    disabled: disabled || isSending,
    onClick: () => {
      void send({ [question]: label });
    },
  });

  return (
    <ConversationCard
      tone={{ role: answers ? "informational" : "needsAnswer" }}
      icon={
        answers ? (
          <CheckIcon fontSize="small" />
        ) : (
          <HelpOutlineIcon fontSize="small" />
        )
      }
      kindLabel={answers ? "Your answer" : "Needs your approval"}
      lead={question}
      footer={
        !answers && startAgentSessions
          ? {
              primary: action(approval.approveLabel),
              secondary: [action(approval.declineLabel)],
            }
          : undefined
      }
      data-testid={`command-approval-${payload.requestId}`}
    >
      <Typography variant="body2">{approval.reason}</Typography>
      <ConversationCardSection label="Command">
        <Box
          component="pre"
          sx={{
            m: 0,
            p: 1.25,
            borderRadius: 1,
            bgcolor: "background.default",
            fontFamily: "monospace",
            fontSize: "0.8125rem",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {approval.command}
        </Box>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block", mt: 0.75, overflowWrap: "anywhere" }}
        >
          In {approval.folder}
        </Typography>
      </ConversationCardSection>
      {choice ? (
        <ConversationCardSection label="You chose">
          <Typography variant="body2">{choice}</Typography>
        </ConversationCardSection>
      ) : (
        <Typography variant="body2" color="text.secondary">
          It runs once, with your full access to this computer.
        </Typography>
      )}
      {error ? <SolidAlert severity="error">{error}</SolidAlert> : null}
    </ConversationCard>
  );
};
