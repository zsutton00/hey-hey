import { Box, Button, Stack, TextField, Typography } from "@mui/material";
import { useState } from "react";
import type { ValidationStep } from "../../api";
import { renderInlineMentions } from "../SmarterTextAreaCard/renderInlineMentions";
import { CommandList } from "./CommandList";
import { VerdictFooter } from "./VerdictFooter";
import { useProjectAccess } from "../ProjectAccess";

export type OneOffVerdictInput =
  | { verdict: "PASSED" }
  | { verdict: "SKIPPED" }
  | { verdict: "FAILED"; note: string };

interface OneOffCheckPanelProps {
  step: ValidationStep;
  saving: boolean;
  onVerdict: (input: OneOffVerdictInput) => void;
  onAskForHelp: (context: string) => void;
  onTurnIntoTest: () => void;
}

/** A check that only matters for this piece of work. Its verdict stays with the walkthrough. */
export const OneOffCheckPanel = ({
  step,
  saving,
  onVerdict,
  onAskForHelp,
  onTurnIntoTest,
}: OneOffCheckPanelProps) => {
  const { startAgentSessions } = useProjectAccess();
  const [failing, setFailing] = useState(false);
  const [note, setNote] = useState("");

  if (failing) {
    return (
      <Stack spacing={2} data-testid="verify-failure-form">
        <Typography variant="h6" component="h2">
          What went wrong?
        </Typography>
        <TextField
          label="What did you see?"
          multiline
          minRows={2}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          slotProps={{ htmlInput: { "data-testid": "verify-failure-note" } }}
        />
        <Stack direction="row" spacing={1}>
          <Button
            variant="contained"
            color="test"
            disabled={saving}
            data-testid="verify-save-failure"
            onClick={() => onVerdict({ verdict: "FAILED", note })}
          >
            Save and go to next check
          </Button>
          <Button
            data-testid="verify-cancel-failure"
            onClick={() => setFailing(false)}
          >
            Back to the check
          </Button>
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack spacing={2} data-testid="verify-one-off">
      <Typography variant="h6" component="h2">
        {renderInlineMentions(step.title, "minimal")}
      </Typography>
      <Typography component="div">
        {renderInlineMentions(step.description, "minimal")}
      </Typography>
      <CommandList actions={step.actions} />
      <Box>
        {startAgentSessions && (
          <Button
            size="small"
            data-testid="verify-turn-into-test"
            onClick={onTurnIntoTest}
          >
            Turn into a Test
          </Button>
        )}
      </Box>
      <VerdictFooter
        disabled={saving}
        verdictsDisabled={false}
        onPassed={() => onVerdict({ verdict: "PASSED" })}
        onWrong={() => setFailing(true)}
        onSkip={() => onVerdict({ verdict: "SKIPPED" })}
        onAskForHelp={() => onAskForHelp(`the check "${step.title}"`)}
      />
    </Stack>
  );
};
