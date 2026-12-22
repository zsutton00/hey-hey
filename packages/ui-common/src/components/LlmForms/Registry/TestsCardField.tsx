import FactCheckOutlinedIcon from "@mui/icons-material/FactCheckOutlined";
import { Alert, Box, Button, Chip, Stack, Typography } from "@mui/material";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ProposalStatus,
  ReportRelatedEntityType,
  ReportType,
  RequirementTestsOutcome,
  UpdateTaskResultStatus,
  ValidationLaunchContextScopeEnum,
  type ProposalResponseDto,
  type ReportDto,
  type TestsCardPayload,
} from "../../../api";
import {
  proposalsClient,
  unifiedApiClient,
} from "../../../clients/serviceClients";
import {
  proposalKeys,
  proposalQueryOptions,
} from "../../../data/collections/proposals";
import { reportsQueryOptions } from "../../../data/collections/reports";
import { useFeatureDocumentContent } from "../../../data/hooks/useFeatureDocumentContent";
import { useInvalidateProposalReview } from "../../../data/hooks/useInvalidateProposalReview";
import { useProposalWorkItemTargets } from "../../../data/hooks/useProposalWorkItemTargets";
import { useSubmitControllerAuthorizedQuestionAnswer } from "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer";
import { WebPathService } from "../../../services/webPathService";
import { getErrorMessage } from "../../../utils/errorUtils";
import {
  FEATURE_REQUIREMENTS_SECTION_KEY,
  readFeatureRequirementsSection,
} from "../../../utils/featureRequirementsSection";
import { log } from "../../../utils/logger";
import { readTestReport, testOutcomeColor } from "../../../utils/testResults";
import { useValidationLauncher } from "../../AgentSession/useValidationLauncher";
import { VERIFY_CHECK_PARAM } from "../../VerifyWalkthrough/verifyWalkthroughModel";
import { ConversationCard } from "../../Conversation/Card/ConversationCard";
import { ConversationCardSection } from "../../Conversation/Card/ConversationCardSection";
import {
  MarkdownRenderer,
  type MarkdownRendererMentionConfig,
} from "../../shared/MarkdownRenderer";
import { TestRequirementCitationsSection } from "../../shared/TestRequirementCitationsSection";
import {
  FailedResultDetails,
  LogBugDialog,
  type RequirementReader,
  type TestFailure,
} from "./TestFailure";
import {
  liveTestIdOf,
  requirementKeysOf,
  resolveTestsCardView,
  type TestsCardEntry,
  type TestsCardResult,
  type TestsCardView,
} from "./testsCardModel";
import type { FieldComponentProps, FieldConfig } from "./types";
import { useIsSupersededCardCopy } from "./useIsSupersededCardCopy";

interface TestsCardFieldProps extends Omit<FieldComponentProps, "config"> {
  config: FieldConfig & { payload: TestsCardPayload };
}

/** A Test's latest result as the card can read it right now. */
type ResultRead =
  TestsCardResult | "loading" | { state: "unavailable"; reason: string };

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

const RESULT_LABEL: Record<TestsCardResult, string> = {
  PASSED: "Passed",
  FAILED: "Failed",
  SETUP_NEEDED: "Setup needed",
  NOT_RUN: "Not run",
};

/** A small solid chip; results use their own colours, everything else stays neutral. */
function ResultChip({ result }: { result: TestsCardResult }) {
  return (
    <Chip
      size="small"
      data-testid="tests-card-result"
      data-result={result}
      label={RESULT_LABEL[result]}
      color={result === "NOT_RUN" ? "default" : testOutcomeColor[result]}
      variant={result === "NOT_RUN" ? "outlined" : "filled"}
    />
  );
}

/**
 * The Tests a coding session added or updated, what each one proves, the
 * requirements still without one, and the way to start checking. Everything
 * but identities is read live, so a decision or result made anywhere shows here.
 */
export function TestsCardField({
  config: { payload },
  context,
}: TestsCardFieldProps) {
  const superseded = useIsSupersededCardCopy(
    context,
    "tests_card",
    payload.requestId,
  );

  if (superseded) {
    return (
      <Typography
        variant="body2"
        color="text.secondary"
        data-testid="tests-card-superseded"
      >
        The Tests list changed. The newest Tests card is further down.
      </Typography>
    );
  }

  return <TestsCard payload={payload} context={context} />;
}

function TestsCard({
  payload,
  context,
}: {
  payload: TestsCardPayload;
  context: TestsCardFieldProps["context"];
}) {
  const { organizationId, projectId } = context;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const invalidateReview = useInvalidateProposalReview();
  const mentionConfig: MarkdownRendererMentionConfig = {
    organizationId,
    projectId,
    navigate,
  };

  const entries = useMemo<TestsCardEntry[]>(
    () => [
      ...payload.testsAdded.map(({ proposalId }) => ({
        proposalId,
        kind: "new" as const,
        testId: null,
      })),
      ...payload.testsUpdated.map(({ proposalId, testId }) => ({
        proposalId,
        kind: "updated" as const,
        testId,
      })),
    ],
    [payload.testsAdded, payload.testsUpdated],
  );

  const proposalReads = useQueries({
    queries: entries.map(({ proposalId }) =>
      proposalQueryOptions(organizationId, projectId, proposalId),
    ),
  });
  const liveIds = entries.flatMap((entry, index) => {
    const id = liveTestIdOf(entry, proposalReads[index]?.data);
    return id ? [id] : [];
  });
  const liveReads = useProposalWorkItemTargets(
    { organizationId, projectId },
    liveIds,
  );
  const resultReads = useQueries({
    queries: liveIds.map((testId) =>
      reportsQueryOptions(organizationId, {
        projectId,
        entityType: ReportRelatedEntityType.Task,
        entityId: testId,
        reportType: ReportType.TestReport,
        limit: 1,
      }),
    ),
  });

  const resultFailures = liveIds.flatMap((testId, index) => {
    const read = resultReads[index];
    return read?.isError && read.data === undefined
      ? [`${testId}:${getErrorMessage(read.error, "unknown")}`]
      : [];
  });
  const resultFailureKey = resultFailures.join("|");
  useEffect(() => {
    if (resultFailureKey) {
      log.warn("conversation_viewer", "Tests card result lookup failed", {
        requestId: payload.requestId,
        failures: resultFailureKey.split("|"),
      });
    }
  }, [payload.requestId, resultFailureKey]);

  const views = entries.map((entry, index) => {
    const read = proposalReads[index];
    const liveId = liveTestIdOf(entry, read?.data);
    return resolveTestsCardView(
      entry,
      {
        proposal: read?.data,
        isLoading: read?.isPending ?? true,
        error: read?.error ?? null,
      },
      liveId ? liveReads[liveId] : undefined,
    );
  });

  const latestReportOf = (testId: string): ReportDto | undefined =>
    resultReads[liveIds.indexOf(testId)]?.data?.[0];

  const resultOf = (testId: string): ResultRead => {
    const read = resultReads[liveIds.indexOf(testId)];
    if (!read || read.isPending) {
      return "loading";
    }
    // A failed read is not an empty history: Not run would claim the Test never ran.
    if (read.isError && read.data === undefined) {
      return {
        state: "unavailable",
        reason: getErrorMessage(read.error, "The request failed."),
      };
    }
    const latest = read.data?.[0];
    const report = latest ? readTestReport(latest) : null;
    return report?.outcome ?? "NOT_RUN";
  };

  // Gaps: requirements with no Test, unless a person since said Tests aren't wanted.
  const inDoubtFeatureIds = liveIds
    .flatMap((testId) => {
      const latest = latestReportOf(testId);
      const report = latest ? readTestReport(latest) : null;
      return (report?.requirementsInDoubt ?? []).map(
        ({ featureId }) => featureId,
      );
    })
    .join("|");
  const featureIds = useMemo(
    () => [
      ...new Set([
        ...payload.requirementsWithoutTests.map(({ featureId }) => featureId),
        ...payload.unreadableFeatureIds,
        ...inDoubtFeatureIds.split("|").filter(Boolean),
      ]),
    ],
    [
      payload.requirementsWithoutTests,
      payload.unreadableFeatureIds,
      inDoubtFeatureIds,
    ],
  );
  const { entries: features, retry: rereadFeature } = useFeatureDocumentContent(
    organizationId,
    projectId,
    featureIds,
  );
  const requirementOf = (featureId: string, requirementId: string) => {
    const entry = features.get(featureId);
    const section = entry?.data?.sections?.find(
      ({ key }) => key === FEATURE_REQUIREMENTS_SECTION_KEY,
    );
    const read = readFeatureRequirementsSection(section?.materializedMarkdown);
    const record =
      read.status === "valid"
        ? read.records.find(({ id }) => id === requirementId)
        : undefined;
    return { entry, record };
  };
  const readRequirement: RequirementReader = (featureId, requirementId) => {
    const { entry, record } = requirementOf(featureId, requirementId);
    return { featureName: entry?.data?.name, statement: record?.statement };
  };
  const gaps = payload.requirementsWithoutTests.filter(
    ({ featureId, requirementId }) =>
      !requirementOf(featureId, requirementId).record?.testsNotWanted,
  );

  const readyViews = views.filter(
    (view): view is Extract<TestsCardView, { state: "ready" }> =>
      view.state === "ready",
  );
  const covered = new Set(
    readyViews
      .filter(({ decision }) => decision !== "rejected")
      .flatMap(({ checkedItems }) => requirementKeysOf(checkedItems)),
  );
  const results = readyViews.flatMap(({ testId, decision }) =>
    testId && decision === "approved" ? [resultOf(testId)] : [],
  );
  const passed = results.filter((result) => result === "PASSED").length;
  const failed = results.filter((result) => result === "FAILED").length;
  const waiting = readyViews.filter(({ decision }) => decision === "waiting");

  // Approved Tests whose latest result is a failure. Being fixed or ready to check
  // again holds only for the result that was sent back; a newer check replaces it.
  const failures = readyViews.flatMap((view): TestFailure[] => {
    if (view.decision !== "approved" || !view.testId) {
      return [];
    }
    const latest = latestReportOf(view.testId);
    const result = latest ? readTestReport(latest) : null;
    if (!latest || result?.outcome !== "FAILED") {
      return [];
    }
    const sentBack = (payload.failuresSentBack ?? []).find(
      ({ testReportId }) => testReportId === latest.id,
    );
    return [
      {
        testId: view.testId,
        testName: view.name,
        reportId: latest.id,
        result,
        fallbackFeatureId:
          requirementKeysOf(view.checkedItems)[0]?.split(":")[0] ?? null,
        sentBack: sentBack?.state ?? null,
      },
    ];
  });
  const failureOf = (testId: string | null) =>
    failures.find((failure) => failure.testId === testId);
  const runnable = readyViews.filter(({ decision }) => decision !== "rejected");

  const [deciding, setDeciding] = useState<string>();
  const [decisionErrors, setDecisionErrors] = useState<Record<string, string>>(
    {},
  );
  const storeDecision = (decided: ProposalResponseDto) =>
    queryClient.setQueryData(
      proposalKeys.detail(
        decided.organizationId,
        decided.projectId,
        decided.id,
      ),
      decided,
    );

  /** The same approval as reviewing the proposal anywhere else. */
  async function decide(
    proposal: ProposalResponseDto,
    approve: boolean,
  ): Promise<boolean> {
    setDeciding(proposal.id);
    setDecisionErrors(({ [proposal.id]: _cleared, ...rest }) => rest);
    try {
      const response = approve
        ? await proposalsClient.updateProposal({
            organizationId,
            projectId,
            proposalId: proposal.id,
            updateProposalDto: { status: ProposalStatus.Approved },
          })
        : await proposalsClient.rejectProposal({
            organizationId,
            projectId,
            proposalId: proposal.id,
            rejectProposalDto: { reason: "Rejected from the Tests card." },
          });
      const decided = approve
        ? (response.data.data as ProposalResponseDto | undefined)
        : (response.data.data as { proposal?: ProposalResponseDto } | undefined)
            ?.proposal;
      if (decided) {
        storeDecision(decided);
      }
      return true;
    } catch (cause) {
      const message = getErrorMessage(cause, "The decision was not saved.");
      log.error("conversation_viewer", "Test proposal decision failed", {
        code: "TESTS_CARD_DECISION_FAILED",
        proposalId: proposal.id,
        approve,
        error: message,
      });
      setDecisionErrors((current) => ({ ...current, [proposal.id]: message }));
      return false;
    } finally {
      setDeciding(undefined);
      await invalidateReview(organizationId, projectId).catch(() => null);
    }
  }

  const { submit } = useSubmitControllerAuthorizedQuestionAnswer(
    organizationId,
    projectId,
    context.agentSessionId,
  );
  // Results asked to be fixed, kept until the session posts a copy of the card with
  // changed failures. In the shared cache so a remount, such as returning from the
  // walkthrough, keeps them.
  const sendingKey = [
    "tests-card",
    payload.requestId,
    "sending",
    JSON.stringify(payload.failuresSentBack ?? []),
  ] as const;
  const { data: sending = [] } = useQuery({
    queryKey: sendingKey,
    queryFn: () => [] as string[],
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const [sendError, setSendError] = useState<string>();
  const unsent = failures.filter(
    ({ sentBack, reportId }) =>
      sentBack === null && !sending.includes(reportId),
  );

  /** Hands the failures to the session that did the work, in one new turn. */
  async function sendBack(toSend: readonly TestFailure[]) {
    const ids = toSend.map(({ reportId }) => reportId);
    setSendError(undefined);
    queryClient.setQueryData<string[]>(sendingKey, (current = []) => [
      ...current,
      ...ids,
    ]);
    try {
      await submit({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentType: payload.agentType,
        // The session sends each result back once, whatever the click.
        idempotencyToken: crypto.randomUUID(),
        answers: { action: "send_back", testReportIds: ids.join(",") },
      });
      log.info("conversation_viewer", "Test failures sent back", {
        requestId: payload.requestId,
        testReportIds: ids,
      });
    } catch (cause) {
      const message = getErrorMessage(cause, "The failure was not sent.");
      log.error("conversation_viewer", "Sending Test failures back failed", {
        code: "TESTS_CARD_SEND_BACK_FAILED",
        requestId: payload.requestId,
        testReportIds: ids,
        error: message,
      });
      queryClient.setQueryData<string[]>(sendingKey, (current = []) =>
        current.filter((id) => !ids.includes(id)),
      );
      setSendError(message);
    }
  }
  const [loggingBug, setLoggingBug] = useState<TestFailure>();

  const launcher = useValidationLauncher({ organizationId, projectId });
  const [runningAll, setRunningAll] = useState(false);
  // Kept in the shared cache, not component state: the walkthrough opens right after, which
  // unmounts this card, and the names must still be here when the person comes back.
  const runAllFailuresKey = [
    "tests-card",
    payload.requestId,
    payload.reportId,
    "run-all-failures",
  ] as const;
  const { data: runAllFailures = [] } = useQuery({
    queryKey: runAllFailuresKey,
    queryFn: () => [] as string[],
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const setRunAllFailures = (names: string[]) =>
    queryClient.setQueryData(runAllFailuresKey, names);

  /** Approves every waiting Test, then opens the walkthrough with the rest. */
  async function approveAndRunAll() {
    setRunningAll(true);
    setRunAllFailures([]);
    const failures: string[] = [];
    for (const view of waiting) {
      if (!(await decide(view.proposal, true))) {
        failures.push(view.name);
      }
    }
    setRunAllFailures(failures);
    await openWalkthrough(null);
    setRunningAll(false);
  }

  /** Opens the walkthrough for this work, at one Test when given. */
  async function openWalkthrough(testId: string | null) {
    const session = await launcher.launch({
      scope: ValidationLaunchContextScopeEnum.Task,
      entityId: payload.taskId,
      taskId: payload.taskId,
    });
    if (!session) {
      return;
    }

    const path = WebPathService.agentSession({
      projectId,
      agentSessionId: session.id,
    });
    navigate(
      testId
        ? `${path}?${new URLSearchParams({ [VERIFY_CHECK_PARAM]: testId }).toString()}`
        : path,
    );
  }

  const testCount = entries.length;
  const lead =
    testCount === 0
      ? `No Tests were drafted. ${plural(gaps.length, "requirement")} still ${gaps.length === 1 ? "has" : "have"} none.`
      : gaps.length === 0
        ? `${plural(testCount, "Test")} check${testCount === 1 ? "s" : ""} this work.`
        : `${plural(testCount, "Test")} check${testCount === 1 ? "s" : ""} this work. ${plural(gaps.length, "requirement")} still ${gaps.length === 1 ? "has" : "have"} none.`;

  return (
    <ConversationCard
      data-testid="tests-card"
      tone={{ role: "tests" }}
      icon={
        <FactCheckOutlinedIcon
          fontSize="small"
          sx={{ color: "var(--card-main)" }}
        />
      }
      kindLabel="Tests"
      chips={
        <>
          <Chip
            size="small"
            variant="outlined"
            label={plural(testCount, "Test")}
          />
          <Chip
            size="small"
            variant="outlined"
            data-testid="tests-card-coverage"
            label={`${covered.size} of ${covered.size + gaps.length} requirements covered`}
          />
          {passed > 0 ? (
            <Chip size="small" color="success" label={`${passed} passed`} />
          ) : null}
          {failed > 0 ? (
            <Chip size="small" color="error" label={`${failed} failed`} />
          ) : null}
        </>
      }
      lead={lead}
      footer={
        runnable.length > 0
          ? {
              content: (
                <Stack spacing={1} sx={{ width: "100%" }}>
                  <Stack
                    direction="row"
                    spacing={1}
                    alignItems="center"
                    useFlexGap
                    sx={{ flexWrap: "wrap" }}
                  >
                    <Button
                      variant="contained"
                      size="small"
                      disableElevation
                      data-testid="tests-card-approve-and-run-all"
                      disabled={runningAll || deciding !== undefined}
                      onClick={() => void approveAndRunAll()}
                      sx={{
                        backgroundColor: "var(--card-main)",
                        color: "var(--card-contrast)",
                        "&:hover": {
                          backgroundColor: "var(--card-main)",
                          filter: "brightness(0.92)",
                        },
                      }}
                    >
                      {waiting.length > 0 ? "Approve and run all" : "Run all"}
                    </Button>
                    <Typography variant="caption" color="text.secondary">
                      Opens the walkthrough: {plural(runnable.length, "Test")}
                    </Typography>
                    {unsent.length > 1 ? (
                      <Button
                        size="small"
                        variant="outlined"
                        data-testid="tests-card-send-all-back"
                        onClick={() => void sendBack(unsent)}
                        sx={{
                          borderColor: "var(--card-main)",
                          color: "var(--card-main)",
                        }}
                      >
                        Send {unsent.length} failures back to be fixed
                      </Button>
                    ) : null}
                  </Stack>
                  {sendError ? (
                    <Alert severity="error" data-testid="tests-card-send-error">
                      The coding session could not be reached, so nothing was
                      sent: {sendError}
                    </Alert>
                  ) : null}
                  {runAllFailures.length > 0 ? (
                    <Alert
                      severity="warning"
                      data-testid="tests-card-run-all-failures"
                    >
                      Could not approve {runAllFailures.join(", ")}. The others
                      went ahead.
                    </Alert>
                  ) : null}
                  {launcher.error ? (
                    <Alert
                      severity="error"
                      data-testid="tests-card-launch-error"
                    >
                      The walkthrough did not open: {launcher.error}
                    </Alert>
                  ) : null}
                </Stack>
              ),
            }
          : undefined
      }
    >
      {payload.outcome === RequirementTestsOutcome.Failed ? (
        <Alert severity="warning" data-testid="tests-card-drafting-failed">
          Drafting the Tests did not finish, so some requirements may be listed
          as having no Test.
        </Alert>
      ) : null}

      {views.map((view) => (
        <TestSection
          key={view.entry.proposalId}
          view={view}
          mentionConfig={mentionConfig}
          result={
            view.state === "ready" &&
            view.decision === "approved" &&
            view.testId
              ? resultOf(view.testId)
              : undefined
          }
          deciding={deciding === view.entry.proposalId || runningAll}
          error={decisionErrors[view.entry.proposalId]}
          onDecide={(proposal, approve) => void decide(proposal, approve)}
          running={runningAll || launcher.isPending}
          onRun={(testId) => void openWalkthrough(testId)}
          failure={failureOf(view.state === "ready" ? view.testId : null)}
          sending={(failure) => sending.includes(failure.reportId)}
          readRequirement={readRequirement}
          onSendBack={(failure) => void sendBack([failure])}
          onLogBug={setLoggingBug}
        />
      ))}

      {gaps.length > 0 ? (
        <ConversationCardSection label="No Test yet">
          <Stack spacing={1.5}>
            {gaps.map(({ featureId, requirementId, reason }) => {
              const { entry, record } = requirementOf(featureId, requirementId);
              return (
                <GapRow
                  key={`${featureId}:${requirementId}`}
                  payload={payload}
                  context={context}
                  featureId={featureId}
                  featureName={entry?.data?.name}
                  requirementId={requirementId}
                  statement={record?.statement}
                  failureReason={
                    payload.outcome === RequirementTestsOutcome.Failed
                      ? reason
                      : undefined
                  }
                  loading={entry === undefined || entry.status === "loading"}
                  mentionConfig={mentionConfig}
                  onRecorded={() => void rereadFeature(featureId)}
                />
              );
            })}
          </Stack>
        </ConversationCardSection>
      ) : null}

      {loggingBug ? (
        <LogBugDialog
          organizationId={organizationId}
          projectId={projectId}
          failure={loggingBug}
          readRequirement={readRequirement}
          onClose={() => setLoggingBug(undefined)}
        />
      ) : null}

      {payload.unreadableFeatureIds.length > 0 ? (
        <Alert severity="warning" data-testid="tests-card-unreadable-features">
          The requirements of{" "}
          {payload.unreadableFeatureIds
            .map((id) => features.get(id)?.data?.name)
            .filter(Boolean)
            .join(", ") || "some Features"}{" "}
          could not be read, so requirements may be missing from this card.
        </Alert>
      ) : null}
    </ConversationCard>
  );
}

function TestSection({
  view,
  mentionConfig,
  result,
  deciding,
  error,
  onDecide,
  running,
  onRun,
  failure,
  sending,
  readRequirement,
  onSendBack,
  onLogBug,
}: {
  view: TestsCardView;
  mentionConfig: MarkdownRendererMentionConfig;
  result: ResultRead | undefined;
  deciding: boolean;
  error: string | undefined;
  onDecide: (proposal: ProposalResponseDto, approve: boolean) => void;
  /** A walkthrough is being opened. */
  running: boolean;
  /** Opens the walkthrough at this approved Test. */
  onRun: (testId: string) => void;
  /** The Test's latest result, when it is a failure. */
  failure: TestFailure | undefined;
  sending: (failure: TestFailure) => boolean;
  readRequirement: RequirementReader;
  onSendBack: (failure: TestFailure) => void;
  onLogBug: (failure: TestFailure) => void;
}) {
  const kindLabel = view.entry.kind === "new" ? "New" : "Updated";

  if (view.state === "loading") {
    return (
      <Typography
        variant="body2"
        color="text.secondary"
        data-testid="tests-card-test-loading"
      >
        Loading Test…
      </Typography>
    );
  }

  if (view.state === "unavailable") {
    return (
      <Alert severity="warning" data-testid="tests-card-test-unavailable">
        This Test could not be loaded: {view.reason}
      </Alert>
    );
  }

  const link =
    view.decision === "approved" && view.testId
      ? `@[task:${view.testId}|${view.name}]`
      : `@[proposal:${view.proposal.id}|${view.name}]`;

  return (
    <Box
      data-testid="tests-card-test"
      data-decision={view.decision}
      sx={{ display: "flex", flexDirection: "column", gap: 1 }}
    >
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        useFlexGap
        sx={{ flexWrap: "wrap" }}
      >
        <Box sx={{ flex: 1, minWidth: 160, fontWeight: 600 }}>
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {link}
          </MarkdownRenderer>
        </Box>
        <Chip size="small" variant="outlined" label={kindLabel} />
        {view.decision === "waiting" ? (
          <>
            <Button
              size="small"
              variant="outlined"
              data-testid="tests-card-approve"
              disabled={deciding}
              onClick={() => onDecide(view.proposal, true)}
              sx={{
                borderColor: "var(--card-main)",
                color: "var(--card-main)",
              }}
            >
              Approve
            </Button>
            <Button
              size="small"
              variant="text"
              data-testid="tests-card-reject"
              disabled={deciding}
              onClick={() => onDecide(view.proposal, false)}
              sx={{ color: "text.secondary" }}
            >
              Reject
            </Button>
          </>
        ) : (
          <Typography
            variant="caption"
            color="text.secondary"
            data-testid="tests-card-decision"
          >
            {view.decision === "approved" ? "Approved" : "Rejected"}
          </Typography>
        )}
        {view.decision === "approved" && view.testId ? (
          <Button
            size="small"
            variant="outlined"
            data-testid="tests-card-run-test"
            disabled={running}
            onClick={() => view.testId && onRun(view.testId)}
            sx={{
              borderColor: "var(--card-main)",
              color: "var(--card-main)",
            }}
          >
            {failure?.sentBack === "READY_TO_CHECK_AGAIN"
              ? "Check again"
              : "Run test"}
          </Button>
        ) : null}
        {typeof result === "string" && result !== "loading" ? (
          <ResultChip result={result} />
        ) : null}
      </Stack>
      {typeof result === "object" ? (
        <Alert severity="warning" data-testid="tests-card-result-unavailable">
          The latest result could not be loaded: {result.reason}
        </Alert>
      ) : null}
      {error ? (
        <Alert severity="error" data-testid="tests-card-decision-error">
          {error}
        </Alert>
      ) : null}
      {failure ? (
        <>
          <FailedResultDetails
            result={failure.result}
            readRequirement={readRequirement}
            mentionConfig={mentionConfig}
          />
          <FailureNextStep
            failure={failure}
            sending={sending(failure)}
            onSendBack={onSendBack}
            onLogBug={onLogBug}
          />
        </>
      ) : null}
      {view.goal ? (
        <LabeledText
          label="Goal"
          text={view.goal}
          mentionConfig={mentionConfig}
        />
      ) : null}
      {view.assumptions ? (
        <LabeledText
          label="Assumes"
          text={view.assumptions}
          mentionConfig={mentionConfig}
        />
      ) : null}
      <ConversationCardSection label="Proves">
        <TestRequirementCitationsSection
          content={view.checkedItems}
          organizationId={mentionConfig.organizationId}
          projectId={mentionConfig.projectId}
          mentionConfig={mentionConfig}
        />
      </ConversationCardSection>
    </Box>
  );
}

/** What the person can do about a failure, or where its fix stands. */
function FailureNextStep({
  failure,
  sending,
  onSendBack,
  onLogBug,
}: {
  failure: TestFailure;
  sending: boolean;
  onSendBack: (failure: TestFailure) => void;
  onLogBug: (failure: TestFailure) => void;
}) {
  if (failure.sentBack === "READY_TO_CHECK_AGAIN") {
    return (
      <Typography
        variant="body2"
        data-testid="tests-card-ready-to-check"
        sx={{ fontWeight: 600 }}
      >
        A fix is ready. Check this Test again to see if it passes.
      </Typography>
    );
  }
  if (failure.sentBack === "BEING_FIXED" || sending) {
    return (
      <Typography
        variant="caption"
        color="text.secondary"
        data-testid="tests-card-being-fixed"
      >
        Sent back to be fixed.
      </Typography>
    );
  }

  return (
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      useFlexGap
      sx={{ flexWrap: "wrap" }}
    >
      <Button
        size="small"
        variant="contained"
        disableElevation
        data-testid="tests-card-send-back"
        onClick={() => onSendBack(failure)}
        sx={{
          backgroundColor: "var(--card-main)",
          color: "var(--card-contrast)",
          "&:hover": {
            backgroundColor: "var(--card-main)",
            filter: "brightness(0.92)",
          },
        }}
      >
        Send back to be fixed
      </Button>
      <Button
        size="small"
        variant="text"
        data-testid="tests-card-log-bug"
        onClick={() => onLogBug(failure)}
        sx={{ color: "text.secondary" }}
      >
        Log a bug
      </Button>
    </Stack>
  );
}

function LabeledText({
  label,
  text,
  mentionConfig,
}: {
  label: string;
  text: string;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  return (
    <ConversationCardSection label={label}>
      <Box sx={{ fontSize: "0.875rem", whiteSpace: "normal" }}>
        <MarkdownRenderer
          mentionConfig={mentionConfig}
          sx={{ color: "text.primary" }}
        >
          {text}
        </MarkdownRenderer>
      </Box>
    </ConversationCardSection>
  );
}

function GapRow({
  payload,
  context,
  featureId,
  featureName,
  requirementId,
  statement,
  failureReason,
  loading,
  mentionConfig,
  onRecorded,
}: {
  payload: TestsCardPayload;
  context: TestsCardFieldProps["context"];
  featureId: string;
  featureName: string | undefined;
  requirementId: string;
  statement: string | undefined;
  /** Why drafting failed to give this requirement a Test. */
  failureReason: string | undefined;
  loading: boolean;
  mentionConfig: MarkdownRendererMentionConfig;
  onRecorded: () => void;
}) {
  const { organizationId, projectId, agentSessionId } = context;
  const { submit } = useSubmitControllerAuthorizedQuestionAnswer(
    organizationId,
    projectId,
    agentSessionId,
  );
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"asked" | "waiting-approval">();
  const [error, setError] = useState<string>();

  async function addTest(requirement: string) {
    setBusy(true);
    setError(undefined);
    try {
      await submit({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentType: payload.agentType,
        idempotencyToken: crypto.randomUUID(),
        answers: {
          action: "add_test",
          featureId,
          requirementId,
          statement: requirement,
        },
      });
      setState("asked");
    } catch (cause) {
      setError(getErrorMessage(cause, "The request was not sent."));
    } finally {
      setBusy(false);
    }
  }

  /** The same requirement update as choosing Not wanted on the Feature. */
  async function notWanted() {
    setBusy(true);
    setError(undefined);
    try {
      const response = await unifiedApiClient.updateTask({
        organizationId,
        projectId,
        taskId: featureId,
        updateTaskDto: {
          requirementOps: [
            { op: "update", targetId: requirementId, testsNotWanted: {} },
          ],
        },
      });
      if (response.data.data?.status === UpdateTaskResultStatus.Pending) {
        setState("waiting-approval");
      }
      onRecorded();
    } catch (cause) {
      const message = getErrorMessage(cause, "The choice was not saved.");
      log.error("conversation_viewer", "Not wanted could not be recorded", {
        code: "TESTS_CARD_NOT_WANTED_FAILED",
        featureId,
        requirementId,
        error: message,
      });
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box
      data-testid="tests-card-gap"
      sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}
    >
      {loading ? (
        <Typography variant="body2" color="text.secondary">
          Loading requirement…
        </Typography>
      ) : statement ? (
        <Typography variant="body2">{statement}</Typography>
      ) : (
        <Typography variant="body2" color="text.secondary">
          This requirement could not be read.
        </Typography>
      )}
      {featureName ? (
        <Box sx={{ fontSize: "0.8125rem" }}>
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {`@[feature:${featureId}|${featureName}]`}
          </MarkdownRenderer>
        </Box>
      ) : null}
      {failureReason ? (
        <Alert severity="warning" data-testid="tests-card-gap-reason">
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {failureReason}
          </MarkdownRenderer>
        </Alert>
      ) : null}
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        useFlexGap
        sx={{ flexWrap: "wrap" }}
      >
        {state === "asked" ? (
          <Typography
            variant="caption"
            color="text.secondary"
            data-testid="tests-card-gap-asked"
          >
            Drafting a Test. It will join the card for review.
          </Typography>
        ) : state === "waiting-approval" ? (
          <Typography
            variant="caption"
            color="text.secondary"
            data-testid="tests-card-gap-pending"
          >
            Not wanted is waiting for approval.
          </Typography>
        ) : (
          <>
            <Button
              size="small"
              variant="text"
              data-testid="tests-card-add-test"
              disabled={busy || !statement}
              onClick={() => statement && void addTest(statement)}
              sx={{ color: "var(--card-main)" }}
            >
              Add a Test
            </Button>
            <Button
              size="small"
              variant="text"
              data-testid="tests-card-not-wanted"
              disabled={busy || loading}
              onClick={() => void notWanted()}
              sx={{ color: "text.secondary" }}
            >
              Not wanted
            </Button>
          </>
        )}
      </Stack>
      {error ? (
        <Alert severity="error" data-testid="tests-card-gap-error">
          {error}
        </Alert>
      ) : null}
    </Box>
  );
}
