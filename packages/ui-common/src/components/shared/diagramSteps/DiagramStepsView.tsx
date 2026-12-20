import React from "react";
import {
  Box,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import type {
  DiagramStepsOutline,
  StepsBranch,
  StepsEntry,
  StepsPathEnd,
} from "./deriveDiagramSteps";
import type { WorkflowGraphChangeState } from "../WorkflowMentionInlineRenderer";

export type DiagramView = "map" | "steps";

/** The Map / Steps switch above a user flow or Process Diagram. */
export const DiagramViewToggle: React.FC<{
  view: DiagramView;
  onChange: (view: DiagramView) => void;
}> = ({ view, onChange }) => (
  <ToggleButtonGroup
    exclusive
    size="small"
    value={view}
    aria-label="Diagram view"
    data-testid="diagram-view-toggle"
    onChange={(_event, next: DiagramView | null) => {
      if (next) {
        onChange(next);
      }
    }}
    sx={{ mb: 1 }}
  >
    <ToggleButton value="map" data-testid="diagram-view-map">
      Map
    </ToggleButton>
    <ToggleButton value="steps" data-testid="diagram-view-steps">
      Steps
    </ToggleButton>
  </ToggleButtonGroup>
);

export interface DiagramStepsViewProps {
  outline: DiagramStepsOutline;
  /** The step's name as the Diagram opens it; plain text when it cannot open. */
  renderStepTitle: (step: { stepId: string; name: string }) => React.ReactNode;
  /** Linked items shown beside a step, as on the map. */
  renderStepLinks?: (stepId: string) => React.ReactNode;
  changeStates?: ReadonlyMap<string, WorkflowGraphChangeState>;
}

const KIND_LABEL: Partial<Record<StepsEntry["stepKind"], string>> = {
  described: "Step",
  decision: "Decision",
};

const pathEndText = (end: StepsPathEnd, branch: StepsBranch): string | null => {
  switch (end.kind) {
    case "end":
      return "End";
    case "goto":
      return `Step ${end.number}`;
    case "rejoin":
      return branch.group === "choice"
        ? `Rejoins at step ${end.number}`
        : `Back to step ${end.number}`;
    case "stops":
      return null;
  }
};

const Row: React.FC<{
  props: DiagramStepsViewProps;
  entry: StepsEntry;
}> = ({ props, entry }) => {
  const { renderStepTitle, renderStepLinks, changeStates } = props;
  const label = KIND_LABEL[entry.stepKind];
  const changeState = changeStates?.get(entry.stepId);
  const { continuation } = entry;

  return (
    <Box
      component="li"
      value={entry.number}
      data-testid="diagram-steps-entry"
      data-step-id={entry.stepId}
      data-change-state={changeState}
      sx={{ mb: 1 }}
    >
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
        <Typography component="span" fontWeight={600}>
          {renderStepTitle(entry)}
        </Typography>
        {label ? (
          <Typography
            component="span"
            variant="caption"
            color="text.secondary"
            sx={{
              border: 1,
              borderColor: "divider",
              borderRadius: 1,
              px: 0.75,
            }}
          >
            {label}
          </Typography>
        ) : null}
        {changeState === "added" || changeState === "changed" ? (
          <Typography
            component="span"
            variant="caption"
            sx={{ color: "success.main", fontWeight: 600 }}
          >
            {changeState === "added" ? "Added" : "Changed"}
          </Typography>
        ) : null}
        {renderStepLinks ? (
          <Box
            sx={{
              position: "relative",
              display: "inline-flex",
              minWidth: 8,
              minHeight: 28,
            }}
          >
            {renderStepLinks(entry.stepId)}
          </Box>
        ) : null}
      </Stack>
      {entry.description ? (
        <Typography variant="body2" color="text.secondary">
          {entry.description}
        </Typography>
      ) : null}
      {continuation.kind === "next" || continuation.kind === "back" ? (
        <Typography variant="body2" color="text.secondary">
          {[
            entry.action,
            continuation.kind === "back"
              ? `back to step ${continuation.number}`
              : null,
          ]
            .filter(Boolean)
            .join(", ")}
        </Typography>
      ) : null}
      {continuation.kind === "end" ? (
        <Typography variant="body2" color="text.secondary">
          End
        </Typography>
      ) : null}
      {entry.choices.length > 0 ? (
        <Branches props={props} branches={entry.choices} />
      ) : null}
    </Box>
  );
};

const Branches: React.FC<{
  props: DiagramStepsViewProps;
  branches: readonly StepsBranch[];
}> = ({ props, branches }) => (
  <Box component="ul" sx={{ listStyle: "none", pl: 2, my: 0.5 }}>
    {branches.map((branch) => (
      <BranchRow key={branch.edgeId} props={props} branch={branch} />
    ))}
  </Box>
);

const BranchRow: React.FC<{
  props: DiagramStepsViewProps;
  branch: StepsBranch;
}> = ({ props, branch }) => {
  const endText = pathEndText(branch.end, branch);
  const leadsToNewSteps = branch.path.length > 0;

  return (
    <Box
      component="li"
      data-testid="diagram-steps-branch"
      data-branch-key={branch.key}
      data-edge-id={branch.edgeId}
      sx={{ mb: 0.75 }}
    >
      <Typography variant="body2">
        <Box component="span" fontWeight={600}>
          {branch.key}.
        </Box>{" "}
        {branch.action ? `${branch.action}` : "Goes to"}
        {leadsToNewSteps ? null : (
          <>
            {branch.action ? ": " : " "}
            {props.renderStepTitle({
              stepId: branch.targetStepId,
              name: branch.targetName,
            })}
            {endText ? ` (${endText.toLowerCase()})` : null}
          </>
        )}
      </Typography>
      {leadsToNewSteps ? (
        <Box component="ol" sx={{ pl: 3, my: 0.5 }}>
          {branch.path.map((entry) => (
            <Row key={entry.stepId} props={props} entry={entry} />
          ))}
        </Box>
      ) : null}
      {leadsToNewSteps && endText ? (
        <Typography variant="body2" color="text.secondary" sx={{ pl: 3 }}>
          {endText}
        </Typography>
      ) : null}
    </Box>
  );
};

/** A Diagram read as numbered steps, built from the Diagram each time it is shown. */
export const DiagramStepsView: React.FC<DiagramStepsViewProps> = (props) => (
  <Box data-testid="diagram-steps-view" sx={{ py: 1 }}>
    {props.outline.sections.map((section) => (
      <Box key={section.title} sx={{ mb: 2 }}>
        <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
          {section.title}
        </Typography>
        <Box component="ol" sx={{ pl: 3, my: 0 }}>
          {section.entries.map((entry) => (
            <Row key={entry.stepId} props={props} entry={entry} />
          ))}
        </Box>
        {section.otherPaths.length > 0 ? (
          <Box data-testid="diagram-steps-other-paths" sx={{ mt: 1 }}>
            <Typography variant="subtitle2" component="h4">
              Other paths
            </Typography>
            <Branches props={props} branches={section.otherPaths} />
          </Box>
        ) : null}
      </Box>
    ))}
  </Box>
);
