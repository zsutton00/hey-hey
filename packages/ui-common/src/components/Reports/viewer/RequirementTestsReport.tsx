import { Alert, Stack, Typography } from "@mui/material";
import { useMemo } from "react";
import {
  EntityType,
  FeatureSyncReportSourceType,
  RequirementTestsOutcome,
  type RequirementTestsReportPayload,
} from "../../../api";
import { useEntityNames } from "../../../data/hooks/useEntityNames";
import { useFeatureDocumentContent } from "../../../data/hooks/useFeatureDocumentContent";
import {
  FEATURE_REQUIREMENTS_SECTION_KEY,
  readFeatureRequirementsSection,
} from "../../../utils/featureRequirementsSection";
import {
  ReportEntityMention,
  ReportItemCard,
  ReportLabeledText,
  ReportPanel,
} from "./reportPrimitives";
import type { ReportRenderer } from "./rendererContract";

/**
 * The Tests a coding session proposed for the requirements and Mockups it delivered,
 * and those left without one, each with the plan for its Test. The report stores only ids, so names and
 * wording are always the current ones.
 */
export const RequirementTestsReport: ReportRenderer<
  RequirementTestsReportPayload
> = ({ payload, report, reportTestId }) => {
  const {
    testsAdded,
    testsUpdated,
    requirementsWithoutTests,
    mockupsWithoutTests = [],
    unreadableFeatureIds,
  } = payload;
  const testId = `${reportTestId}-requirement-tests`;

  const namedEntities = useMemo(
    () => [
      ...[...testsAdded, ...testsUpdated].map(({ proposalId }) => ({
        entityId: proposalId,
        entityType: EntityType.Proposal,
      })),
      ...(payload.mockupsWithoutTests ?? []).map(({ mockupId }) => ({
        entityId: mockupId,
        entityType: EntityType.Task,
      })),
    ],
    [testsAdded, testsUpdated, payload.mockupsWithoutTests],
  );
  const { names } = useEntityNames({
    organizationId: report.organizationId,
    entities: namedEntities,
  });
  const featureIds = useMemo(
    () => [
      ...new Set([
        ...requirementsWithoutTests.map(({ featureId }) => featureId),
        ...(payload.mockupsWithoutTests ?? []).map(
          ({ featureId }) => featureId,
        ),
        ...unreadableFeatureIds,
      ]),
    ],
    [
      requirementsWithoutTests,
      payload.mockupsWithoutTests,
      unreadableFeatureIds,
    ],
  );
  const { entries: features } = useFeatureDocumentContent(
    report.organizationId,
    report.projectId ?? "",
    featureIds,
  );

  const proposal = (proposalId: string) => (
    <ReportEntityMention
      key={proposalId}
      entityType={EntityType.Proposal}
      entityId={proposalId}
      entityName={
        names.get(`${EntityType.Proposal}:${proposalId}`) ?? "Test proposal"
      }
    />
  );
  const feature = (featureId: string) => (
    <ReportEntityMention
      key={featureId}
      entityType={FeatureSyncReportSourceType.Feature}
      entityId={featureId}
      entityName={features.get(featureId)?.data?.name ?? "Feature"}
    />
  );
  const statementOf = (featureId: string, requirementId: string) => {
    const entry = features.get(featureId);
    const section = entry?.data?.sections?.find(
      ({ key }) => key === FEATURE_REQUIREMENTS_SECTION_KEY,
    );
    const read = readFeatureRequirementsSection(section?.materializedMarkdown);
    const statement =
      read.status === "valid"
        ? read.records.find(({ id }) => id === requirementId)?.statement
        : undefined;
    if (statement) {
      return statement;
    }

    return entry?.status === "loading"
      ? "Loading requirement…"
      : "This requirement could not be read.";
  };

  const planAndReason = (plan?: string, reason?: string) => (
    <>
      {plan ? <ReportLabeledText label="Plan" value={plan} /> : null}
      {reason ? (
        <ReportLabeledText label="Why" renderMentions value={reason} />
      ) : null}
    </>
  );

  return (
    <Stack data-testid={testId} spacing={1.5}>
      {payload.outcome === RequirementTestsOutcome.Failed ? (
        <Alert severity="warning" data-testid={`${testId}-failed`}>
          Drafting the Tests did not finish.
          {payload.failureReason ? ` ${payload.failureReason}` : ""}
        </Alert>
      ) : null}
      <ReportPanel
        emptyMessage="No Tests added."
        isEmpty={testsAdded.length === 0}
        testId={`${testId}-added`}
        title="Tests added"
      >
        <Stack spacing={0.5} alignItems="flex-start">
          {testsAdded.map(({ proposalId }) => proposal(proposalId))}
        </Stack>
      </ReportPanel>
      <ReportPanel
        emptyMessage="No Tests updated."
        isEmpty={testsUpdated.length === 0}
        testId={`${testId}-updated`}
        title="Tests updated"
      >
        <Stack spacing={0.5} alignItems="flex-start">
          {testsUpdated.map(({ proposalId }) => proposal(proposalId))}
        </Stack>
      </ReportPanel>
      <ReportPanel
        emptyMessage="Every requirement that could be read has a Test or doesn't want one."
        isEmpty={requirementsWithoutTests.length === 0}
        testId={`${testId}-gaps`}
        title="Requirements without a Test"
      >
        <Stack spacing={1}>
          {requirementsWithoutTests.map(
            ({ featureId, requirementId, reason, plan }) => (
              <ReportItemCard
                key={`${featureId}:${requirementId}`}
                testId={`${testId}-gap`}
                title={feature(featureId)}
              >
                <Typography variant="body2">
                  {statementOf(featureId, requirementId)}
                </Typography>
                {planAndReason(plan, reason)}
              </ReportItemCard>
            ),
          )}
        </Stack>
      </ReportPanel>
      {mockupsWithoutTests.length > 0 ? (
        <ReportPanel
          testId={`${testId}-mockup-gaps`}
          title="Mockups without a Test"
        >
          <Stack spacing={1}>
            {mockupsWithoutTests.map(
              ({ featureId, mockupId, reason, plan }) => (
                <ReportItemCard
                  key={mockupId}
                  testId={`${testId}-mockup-gap`}
                  title={feature(featureId)}
                >
                  <ReportEntityMention
                    entityType={EntityType.Task}
                    entityId={mockupId}
                    entityName={
                      names.get(`${EntityType.Task}:${mockupId}`) ?? "Mockup"
                    }
                  />
                  {planAndReason(plan, reason)}
                </ReportItemCard>
              ),
            )}
          </Stack>
        </ReportPanel>
      ) : null}
      {unreadableFeatureIds.length > 0 ? (
        <ReportPanel
          testId={`${testId}-unreadable`}
          title="Features whose requirements could not be read"
        >
          <Stack spacing={0.5} alignItems="flex-start">
            {unreadableFeatureIds.map(feature)}
          </Stack>
        </ReportPanel>
      ) : null}
    </Stack>
  );
};
