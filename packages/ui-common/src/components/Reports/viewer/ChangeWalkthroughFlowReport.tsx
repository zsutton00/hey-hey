import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import { Box, Stack, Typography } from "@mui/material";
import uniq from "lodash/uniq.js";
import React from "react";
import { useTranslation } from "react-i18next";
import type {
  ChangeWalkthroughFlowStep,
  ChangeWalkthroughReportPayloadV2,
  ChangeWalkthroughSupportingGroup,
} from "../../../api";
import { useProjectContext } from "../../../contexts/ProjectContext";
import { ReportItemCard, ReportLabeledText } from "./reportPrimitives";
import type { ReportRenderer } from "./rendererContract";
import { WalkthroughContextLinks } from "./WalkthroughContextLinks";
import { WalkthroughExcerpts } from "./WalkthroughExcerpts";
import { WalkthroughMarkdown } from "./WalkthroughMarkdown";
import { WalkthroughPartPreviews } from "./WalkthroughPartPreviews";

interface ProjectScope {
  organizationId: string;
  projectId: string;
}

/** What happens in unchanged parts on the way to the next changed step. */
const FlowBridge: React.FC<{ text: string }> = ({ text }) => (
  <Stack
    direction="row"
    spacing={1}
    data-testid="walkthrough-bridge"
    sx={{ px: 1.5, pb: 1.5, color: "text.secondary" }}
  >
    <ArrowDownwardIcon aria-hidden fontSize="small" />
    <Box sx={{ minWidth: 0 }}>
      <WalkthroughMarkdown text={text} muted />
    </Box>
  </Stack>
);

/**
 * One changed part of the system. Without a project to read Diagrams from, the
 * step shows no preview.
 */
const FlowStepCard: React.FC<{
  step: ChangeWalkthroughFlowStep;
  position: number;
  runId: string;
  scope: ProjectScope | undefined;
}> = ({ step, position, runId, scope }) => {
  const { t } = useTranslation();
  const elementIds = uniq(
    step.diagramElementRefs?.map(({ diagramElementId }) => diagramElementId),
  );

  return (
    <ReportItemCard
      title={
        <Typography
          component="h2"
          variant="h5"
          sx={{ fontWeight: 650, fontSize: "1.35rem" }}
        >
          {position}. {step.name}
        </Typography>
      }
      testId="walkthrough-flow-step"
    >
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <WalkthroughMarkdown text={step.role} lead />
        {scope && elementIds.length > 0 ? (
          <WalkthroughPartPreviews {...scope} elementIds={elementIds} />
        ) : null}
        {scope &&
        (step.designRefs?.length ||
          (elementIds.length && step.recentTaskRefs?.length)) ? (
          <WalkthroughContextLinks {...scope} step={step} />
        ) : null}
        <ReportLabeledText
          label={t("changeWalkthrough.whatChanged")}
          labelFontSize="0.75rem"
          value={<WalkthroughMarkdown text={step.whatChanged} />}
        />
        <WalkthroughExcerpts steps={step.walkthrough} runId={runId} />
        <ReportLabeledText
          label={t("changeWalkthrough.behavioralConsequence")}
          labelFontSize="0.75rem"
          value={<WalkthroughMarkdown text={step.behavioralConsequence} />}
        />
      </Stack>
    </ReportItemCard>
  );
};

/** Tests, migrations, generated files and the like, kept out of the flow. */
const SupportingChanges: React.FC<{
  groups: readonly ChangeWalkthroughSupportingGroup[];
  runId: string;
}> = ({ groups, runId }) => {
  const { t } = useTranslation();

  return (
    <Stack spacing={1.5} data-testid="walkthrough-supporting-changes">
      <Typography component="h2" variant="subtitle2" sx={{ fontWeight: 650 }}>
        {t("changeWalkthrough.supportingChanges")}
      </Typography>
      {groups.map((group, groupIndex) => (
        <ReportItemCard
          key={groupIndex}
          title={
            <Typography
              component="h3"
              variant="subtitle1"
              sx={{ fontWeight: 650 }}
            >
              {group.title}
            </Typography>
          }
          testId="walkthrough-supporting-group"
        >
          <Stack spacing={2} sx={{ minWidth: 0 }}>
            {group.changes.map((change, changeIndex) => (
              <Stack key={changeIndex} spacing={1}>
                {/* The group heading already sits directly above the first change. */}
                {changeIndex === 0 &&
                change.title.trim() === group.title.trim() ? null : (
                  <Typography
                    component="h4"
                    variant="body2"
                    sx={{ fontWeight: 650 }}
                  >
                    {change.title}
                  </Typography>
                )}
                <WalkthroughMarkdown text={change.explanation} />
                <WalkthroughExcerpts
                  steps={change.walkthrough ?? []}
                  runId={runId}
                />
              </Stack>
            ))}
          </Stack>
        </ReportItemCard>
      ))}
    </Stack>
  );
};

/**
 * A schemaVersion 2 walkthrough: the changed parts of the system in the order
 * the behavior runs through them, then the supporting changes.
 */
export const ChangeWalkthroughFlowReport: ReportRenderer<
  ChangeWalkthroughReportPayloadV2
> = ({ report, payload }) => {
  const { t } = useTranslation();
  const projectContext = useProjectContext();
  const organizationId =
    report.organizationId ?? projectContext?.organizationId;
  const projectId = report.projectId ?? projectContext?.projectId;
  const scope =
    organizationId && projectId ? { organizationId, projectId } : undefined;
  const supportingChanges = payload.supportingChanges ?? [];
  const changedNothing =
    payload.steps.length === 0 && supportingChanges.length === 0;

  return (
    <Stack
      spacing={3}
      data-testid="change-walkthrough-flow-report"
      sx={{ minWidth: 0 }}
    >
      <ReportLabeledText
        label={t("changeWalkthrough.summary")}
        value={<WalkthroughMarkdown text={payload.summary} />}
      />
      {payload.steps.length > 0 ? (
        <Stack
          spacing={1.5}
          component="ol"
          sx={{ listStyle: "none", m: 0, p: 0 }}
        >
          {payload.steps.map((step, index) => (
            <Box component="li" key={index} sx={{ minWidth: 0 }}>
              {step.bridgeBefore ? (
                <FlowBridge text={step.bridgeBefore} />
              ) : null}
              <FlowStepCard
                step={step}
                position={index + 1}
                runId={payload.targetRunId}
                scope={scope}
              />
            </Box>
          ))}
        </Stack>
      ) : null}
      {changedNothing ? (
        <Typography
          color="text.secondary"
          variant="body2"
          data-testid="walkthrough-no-changes"
        >
          {t("changeWalkthrough.noChanges")}
        </Typography>
      ) : null}
      {supportingChanges.length > 0 ? (
        <SupportingChanges
          groups={supportingChanges}
          runId={payload.targetRunId}
        />
      ) : null}
    </Stack>
  );
};
