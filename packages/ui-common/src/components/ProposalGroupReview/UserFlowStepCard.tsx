import React from "react";
import { Box, ButtonBase, Stack, Typography } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import { MarkdownRenderer } from "../shared/MarkdownRenderer";
import type { UserFlowStepKind } from "../shared/diagramElementMetadata";
import { JOURNEY_SCREEN_WIDTH } from "./JourneyScreen";

/** Solid fills for a decision card, readable in light and dark. */
const DECISION_COLORS = {
  light: { border: "#dc8a00", fill: "#fff7e6", label: "#93590c" },
  dark: { border: "#e0a030", fill: "#33270f", label: "#f2c16b" },
} as const;

const decisionColor =
  (part: keyof (typeof DECISION_COLORS)["light"]) => (theme: Theme) =>
    DECISION_COLORS[theme.palette.mode][part];

/** One choice offered on a decision card in the walkthrough. */
export interface UserFlowStepChoice {
  edgeId: string;
  label: string | null;
  targetStepId: string;
  targetName: string;
}

/**
 * A user flow step that is not a screen: a described step or a decision, drawn
 * as a flat card the size of a screen, with its kind, name and description
 * inside. In the walkthrough a decision offers its choices as buttons.
 */
export const UserFlowStepCard: React.FC<{
  kind: Exclude<UserFlowStepKind, "screen">;
  name: string;
  description: string | null;
  /** Map cards fill the screen column; walkthrough cards are larger and centred. */
  size: "map" | "walkthrough";
  /** Walkthrough decisions only: each outgoing choice as a button. */
  choices?: readonly UserFlowStepChoice[];
  onChoose?: (targetStepId: string) => void;
}> = ({ kind, name, description, size, choices = [], onChoose }) => {
  const isDecision = kind === "decision";
  const isMap = size === "map";

  return (
    <Stack
      data-testid="user-flow-step-card"
      data-step-kind={kind}
      alignItems="center"
      justifyContent="center"
      spacing={1.25}
      sx={{
        width: isMap ? JOURNEY_SCREEN_WIDTH : "100%",
        maxWidth: isMap ? "100%" : 720,
        aspectRatio: isMap ? "4 / 3" : undefined,
        minHeight: isMap ? undefined : 320,
        mx: isMap ? undefined : "auto",
        p: 4,
        textAlign: "center",
        borderRadius: 2,
        border: "2px solid",
        borderColor: isDecision ? decisionColor("border") : "grey.400",
        bgcolor: isDecision ? decisionColor("fill") : "background.paper",
        color: "text.primary",
        overflow: "hidden",
      }}
    >
      <Typography
        variant="overline"
        fontWeight={700}
        sx={{
          lineHeight: 1.5,
          color: isDecision ? decisionColor("label") : "text.secondary",
        }}
      >
        {isDecision ? "◇ Decision" : "Step"}
      </Typography>
      <Typography variant={isMap ? "h5" : "h4"} component="h3">
        {name}
      </Typography>
      {description ? (
        <Typography
          component="div"
          variant="body1"
          color="text.secondary"
          data-testid="user-flow-step-description"
          sx={
            isMap
              ? {
                  display: "-webkit-box",
                  WebkitLineClamp: 4,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }
              : undefined
          }
        >
          <MarkdownRenderer>{description}</MarkdownRenderer>
        </Typography>
      ) : null}
      {isDecision && choices.length > 0 ? (
        <Stack spacing={0.75} sx={{ width: "100%", maxWidth: 360, pt: 1 }}>
          {choices.map((choice) => (
            <ButtonBase
              key={choice.edgeId}
              onClick={() => onChoose?.(choice.targetStepId)}
              data-testid="user-flow-decision-choice"
              data-target-id={choice.targetStepId}
              sx={{
                justifyContent: "flex-start",
                textAlign: "left",
                px: 1.5,
                py: 1,
                borderRadius: 2,
                border: 1,
                borderColor: "divider",
                bgcolor: "background.paper",
                "&:hover": { borderColor: "primary.main" },
              }}
            >
              <Box component="span" sx={{ typography: "body2" }}>
                {choice.label ? (
                  <Box component="span" fontWeight={600}>
                    {choice.label}
                  </Box>
                ) : null}
                <Box component="span" sx={{ color: "primary.main" }}>
                  {`${choice.label ? " " : ""}→ ${choice.targetName}`}
                </Box>
              </Box>
            </ButtonBase>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
};
