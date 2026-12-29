import { Box, Button, Stack } from "@mui/material";
import { useProjectAccess } from "../ProjectAccess";

interface VerdictFooterProps {
  /** Nothing can be chosen, for example while a verdict is saving. */
  disabled: boolean;
  /** Only Skip is offered, for a check that can't be carried out. */
  verdictsDisabled: boolean;
  onPassed: () => void;
  onWrong: () => void;
  onSkip: () => void;
  onAskForHelp: () => void;
}

/** The person's verdict. Green and red are only for these results. */
export const VerdictFooter = ({
  disabled,
  verdictsDisabled,
  onPassed,
  onWrong,
  onSkip,
  onAskForHelp,
}: VerdictFooterProps) => {
  const { startAgentSessions } = useProjectAccess();
  if (!startAgentSessions) {
    return null;
  }

  return (
    <Stack
      direction="row"
      spacing={1}
      data-testid="verify-verdict"
      sx={{
        alignItems: "center",
        flexWrap: "wrap",
        borderTop: 1,
        borderColor: "divider",
        pt: 2,
      }}
    >
      <Button
        variant="contained"
        color="success"
        disabled={disabled || verdictsDisabled}
        data-testid="verify-mark-passed"
        onClick={onPassed}
      >
        Passed
      </Button>
      <Button
        variant="outlined"
        color="error"
        disabled={disabled || verdictsDisabled}
        data-testid="verify-mark-failed"
        onClick={onWrong}
      >
        Something's wrong
      </Button>
      <Button disabled={disabled} data-testid="verify-skip" onClick={onSkip}>
        Skip
      </Button>
      <Box sx={{ flex: 1 }} />
      <Button
        variant="outlined"
        data-testid="verify-ask-help"
        onClick={onAskForHelp}
      >
        Ask for help
      </Button>
    </Stack>
  );
};
