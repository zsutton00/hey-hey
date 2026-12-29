import AccountTree from "@mui/icons-material/AccountTree";
import Autorenew from "@mui/icons-material/Autorenew";
import Error from "@mui/icons-material/Error";
import Info from "@mui/icons-material/Info";
import Warning from "@mui/icons-material/Warning";
import { Stack, Typography } from "@mui/material";
import type { CodingPlanDiscrepancy } from "../../../api";
import { renderInlineMentions } from "../../SmarterTextAreaCard/renderInlineMentions";
import type { FieldComponentProps } from "./types";

const severityPresentation = {
  high: { Icon: Error, color: "error.main", label: "High" },
  medium: { Icon: Warning, color: "warning.main", label: "Medium" },
  low: { Icon: Info, color: "info.main", label: "Low" },
} satisfies Record<
  CodingPlanDiscrepancy["severity"],
  { Icon: typeof Error; color: string; label: string }
>;

export function CodingPlanDiscrepancyField({ config }: FieldComponentProps) {
  const issue = config.payload as CodingPlanDiscrepancy;
  return <CodingPlanDiscrepancyCard issue={issue} />;
}

export function CodingPlanDiscrepancyCard({
  issue,
}: {
  issue: CodingPlanDiscrepancy;
}) {
  const { Icon, color, label } = severityPresentation[issue.severity];
  // Answered findings are filtered out before this card, so a change to existing
  // behavior here is one the user has not spoken to. `repair_planned` is its
  // name in plans saved before the rename.
  const changesBehavior =
    issue.disposition === "changes_existing_behavior" ||
    issue.disposition === "repair_planned";

  return (
    <Stack
      direction="row"
      spacing={1.5}
      alignItems="flex-start"
      data-testid="coding-plan-discrepancy"
    >
      {changesBehavior ? (
        <Autorenew
          titleAccess="Changes existing behavior"
          sx={{
            color: "text.secondary",
            fontSize: 28,
            flexShrink: 0,
            mt: 0.25,
          }}
        />
      ) : (
        <Icon
          titleAccess={`${label} severity`}
          sx={{ color, fontSize: 28, flexShrink: 0, mt: 0.25 }}
        />
      )}
      <Stack spacing={1} sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          {issue.category === "project_context" ? (
            <Stack
              direction="row"
              spacing={0.5}
              alignItems="center"
              data-testid="coding-plan-discrepancy-category"
            >
              <AccountTree
                titleAccess="Project context"
                sx={{ fontSize: 18, color: "secondary.main" }}
              />
              <Typography variant="caption" fontWeight={600}>
                Project context
              </Typography>
            </Stack>
          ) : null}
          <Typography variant="caption" fontWeight={600}>
            {label}
          </Typography>
          {changesBehavior ? (
            <Typography variant="caption" color="text.secondary">
              Changes existing behavior
            </Typography>
          ) : null}
        </Stack>
        <Typography component="div">
          {renderInlineMentions(issue.discrepancyText)}
        </Typography>
        <Stack spacing={0.5}>
          <Typography variant="body2" fontWeight={600}>
            What I will do
          </Typography>
          <Typography component="div" variant="body2">
            {renderInlineMentions(issue.reasoning)}
          </Typography>
        </Stack>
      </Stack>
    </Stack>
  );
}
