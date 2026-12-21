import { Box, Typography } from "@mui/material";
import type { ValidationAction } from "../../api";

/** The requests or commands a person runs for a check with no screen. */
export const CommandList = ({ actions }: { actions: ValidationAction[] }) => {
  const commands = actions.flatMap((action) =>
    action.type === "command_line" && action.command ? [action] : [],
  );
  if (commands.length === 0) {
    return null;
  }

  return (
    <Box data-testid="verify-commands">
      <Typography variant="subtitle2">Run</Typography>
      {commands.map((action, index) => (
        <Box
          key={`${String(index)}-${action.command ?? ""}`}
          component="pre"
          data-testid="verify-command"
          sx={{
            m: 0,
            mt: 1,
            p: 1,
            borderRadius: 1,
            bgcolor: "action.hover",
            fontFamily: "monospace",
            whiteSpace: "pre-wrap",
          }}
        >
          {action.workingDirectory
            ? `cd ${action.workingDirectory} && ${action.command ?? ""}`
            : action.command}
        </Box>
      ))}
    </Box>
  );
};
