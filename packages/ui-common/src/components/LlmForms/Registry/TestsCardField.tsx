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
  ValidationLaunchContextScopeEnum,
  type AgentSessionDto,
  type ProposalResponseDto,
  type ReportDto,
  type RequirementTestsUncoveredRequirement,
  type TestsCardPayload,
} from "../../../api";
import { proposalsClient } from "../../../clients/serviceClients";
import {
  proposalKeys,
  proposalQueryOptions,
} from "../../../data/collections/proposals";
import { reportsQueryOptions } from "../../../data/collections/reports";
import { useAgentSession } from "../../../data/hooks/useAgentSession";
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
import { StartValidationDialog } from "../../AgentSession/StartValidationDialog";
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
  GapRow,
  GuidanceField,
  RequirementText,
  SubmitChoices,
} from "./TestsCardGaps";
import {
  isCoveringTest,
  liveTestIdOf,
  requirementKey,
  requirementKeysOf,
  resolveTestsCardView,
  testsCardEntries,
  type TestsCardEntry,
  type TestsCardEntryKind,
  type TestsCardResult,
  type TestsCardView,
} from "./testsCardModel";
import type { FieldComponentProps, FieldConfig } from "./types";
import { useIsSupersededCardCopy } from "./useIsSupersededCardCopy";
import { useTestsCardChoices } from "./useTestsCardChoices";
import { useProjectAccess } from "../../ProjectAccess";

interface TestsCardFieldProps extends Omit<FieldComponentProps, "config"> {
  config: FieldConfig & { payload: TestsCardPayload };
}

/** A Test's latest result as the card can read it right now. */
type ResultRead =
  TestsCardResult | "loading" | { state: "unavailable"; reason: string };

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

/** Says what this session did to a Test; one it only found needs no label. */
const KIND_LABEL: Record<TestsCardEntryKind, string | null> = {
  new: "New",
  updated: "Updated",
  existing: null,
};

const entryKey = ({ proposalId, testId }: TestsCardEntry): string =>
  proposalId ?? testId ?? "";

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

/** A mention of the Test: the live one once approved, its proposal until then. */
const testMention = (
  view: Extract<TestsCardView, { state: "ready" }>,
): string =>
  view.proposal && !(view.decision === "approved" && view.testId)
    ? `@[proposal:${view.proposal.id}|${view.name}]`
    : `@[task:${view.testId}|${view.name}]`;

/**
 * The requirements a coding session delivered, the Tests that check them, the
 * choice to test or leave the others, and the way to start checking. Everything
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
  const { changeContent, startAgentSessions } = useProjectAccess();
  const { organizationId, projectId } = context;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const invalidateReview = useInvalidateProposalReview();
  const mentionConfig: MarkdownRendererMentionConfig = {
    organizationId,
    projectId,
    navigate,
  };

  const entries = useMemo(() => testsCardEntries(payload), [payload]);
  const proposalIds = entries.flatMap(({ proposalId }) =>
    proposalId ? [proposalId] : [],
  );
  const proposalReads = useQueries({
    queries: proposalIds.map((proposalId) =>
      proposalQueryOptions(organizationId, projectId, proposalId),
    ),
  });
  const proposalReadOf = ({ proposalId }: { proposalId: string | null }) =>
    proposalId ? proposalReads[proposalIds.indexOf(proposalId)] : undefined;
  const liveIds = [
    ...new Set(
      entries.flatMap((entry) => {
        const id = liveTestIdOf(entry, proposalReadOf(entry)?.data);
        return id ? [id] : [];
      }),
    ),
  ];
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

  const cards = entries.map((entry) => {
    const read = proposalReadOf(entry);
    const liveId = liveTestIdOf(entry, read?.data);
    const view = resolveTestsCardView(
      entry,
      {
        proposal: read?.data,
        isLoading: read?.isPending ?? true,
        error: read?.error ?? null,
      },
      liveId ? liveReads[liveId] : undefined,
    );
    return { entry, liveId, view };
  });
  // Once approved, a Test this session proposed can also be named as an existing one.
  const views = cards
    .filter(
      ({ entry, liveId }, index) =>
        entry.kind !== "existing" ||
        liveId === null ||
        cards.findIndex((card) => card.liveId === liveId) === index,
    )
    .map(({ view }) => view);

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
        ...[
          ...(payload.requirementsWithTests ?? []),
          ...payload.requirementsWithoutTests,
        ].map(({ featureId }) => featureId),
        ...payload.unreadableFeatureIds,
        ...inDoubtFeatureIds.split("|").filter(Boolean),
      ]),
    ],
    [
      payload.requirementsWithTests,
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
  const textOf = (featureId: string, requirementId: string) => {
    const { entry, record } = requirementOf(featureId, requirementId);
    return {
      featureId,
      featureName: entry?.data?.name,
      statement: record?.statement,
      loading: entry === undefined || entry.status === "loading",
    };
  };

  const listed = (payload.requirementsWithTests ?? []).map(
    ({ tests, ...requirement }) => ({
      requirement,
      tests: tests.flatMap((test) => {
        const view = cards.find(({ entry, liveId }) =>
          isCoveringTest(test, entry, liveId),
        )?.view;
        // A proposed Test the person has since rejected no longer checks anything. An existing
        // one still does, even when they reject this session's change to it.
        const rejected =
          Boolean(test.proposalId) &&
          view?.state === "ready" &&
          view.decision === "rejected";
        return view && !rejected ? [{ view, testId: test.testId ?? null }] : [];
      }),
    }),
  );
  const tested = listed.filter(({ tests }) => tests.length > 0);
  const gaps: RequirementTestsUncoveredRequirement[] = [
    ...payload.requirementsWithoutTests,
    ...listed
      .filter(({ tests }) => tests.length === 0)
      .map(({ requirement }) => requirement),
  ].filter(
    ({ featureId, requirementId }) =>
      !requirementOf(featureId, requirementId).record?.testsNotWanted,
  );
  const choices = useTestsCardChoices(
    payload,
    context,
    gaps,
    (featureId) => void rereadFeature(featureId),
  );

  const readyViews = views.filter(
    (view): view is Extract<TestsCardView, { state: "ready" }> =>
      view.state === "ready",
  );
  // Cards posted before coverage was recorded count what their own Tests say they check.
  const coveredCount = payload.requirementsWithTests
    ? tested.length
    : new Set(
        readyViews
          .filter(({ decision }) => decision !== "rejected")
          .flatMap(({ checkedItems }) => requirementKeysOf(checkedItems)),
      ).size;
  const results = readyViews.flatMap(({ testId, decision }) =>
    testId && decision === "approved" ? [resultOf(testId)] : [],
  );
  const passed = results.filter((result) => result === "PASSED").length;
  const failed = results.filter((result) => result === "FAILED").length;
  const waiting = readyViews.flatMap(({ name, proposal, decision }) =>
    proposal && decision === "waiting" ? [{ name, proposal }] : [],
  );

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

  // The computer that did the work is offered first for checking it.
  const { agentSession: codingSession } = useAgentSession(
    organizationId,
    projectId,
    context.agentSessionId,
  );
  // The walkthrough being started: at one Test, or from the first when null.
  const [startingWalkthrough, setStartingWalkthrough] = useState<{
    testId: string | null;
  }>();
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

  /** Approves every waiting Test, then starts the walkthrough with the rest. */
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
    setRunningAll(false);
    setStartingWalkthrough({ testId: null });
  }

  /** Opens the started walkthrough, at one Test when given. */
  function openWalkthrough(session: AgentSessionDto, testId: string | null) {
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

  const testCount = views.length;
  const hasOwnTests =
    payload.testsAdded.length + payload.testsUpdated.length > 0;
  const testsLead = `${plural(testCount, "Test")} check${testCount === 1 ? "s" : ""} this work.`;
  const gapCount = plural(gaps.length, "requirement");
  const has = gaps.length === 1 ? "has" : "have";
  const lead =
    gaps.length === 0
      ? testCount === 0
        ? "No requirement is waiting for a Test."
        : testsLead
      : hasOwnTests
        ? `${testsLead} ${gapCount} still ${has} none.`
        : `${gapCount} ${has} no Test. Choose the ones you want tested.`;

  // Choosing what to test comes first; running takes over once there are Tests to run.
  const canRunAll =
    startAgentSessions &&
    runnable.length > 0 &&
    (hasOwnTests || gaps.length === 0);
  const canAnswerGaps = changeContent && choices.hasOpen;
  const submitIsPrimary = canAnswerGaps && !canRunAll;
  const alerts = [
    sendError ? (
      <Alert key="send" severity="error" data-testid="tests-card-send-error">
        The coding session could not be reached, so nothing was sent:{" "}
        {sendError}
      </Alert>
    ) : null,
    runAllFailures.length > 0 ? (
      <Alert
        key="run-all"
        severity="warning"
        data-testid="tests-card-run-all-failures"
      >
        Could not approve {runAllFailures.join(", ")}. The others went ahead.
      </Alert>
    ) : null,
  ].filter(Boolean);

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
            label={`${coveredCount} of ${coveredCount + gaps.length} requirements covered`}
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
        canRunAll || submitIsPrimary || alerts.length > 0
          ? {
              content: (
                <Stack spacing={1} sx={{ width: "100%" }}>
                  {submitIsPrimary ? (
                    <SubmitChoices choices={choices} primary />
                  ) : null}
                  {canRunAll ? (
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
                  ) : null}
                  {alerts}
                </Stack>
              ),
            }
          : undefined
      }
    >
      {payload.outcome === RequirementTestsOutcome.Failed ? (
        <Alert severity="warning" data-testid="tests-card-drafting-failed">
          Reading or drafting the Tests did not finish, so some requirements may
          be listed as having no Test.
        </Alert>
      ) : null}

      {views.map((view) => (
        <TestSection
          key={entryKey(view.entry)}
          view={view}
          mentionConfig={mentionConfig}
          result={
            view.state === "ready" &&
            view.decision === "approved" &&
            view.testId
              ? resultOf(view.testId)
              : undefined
          }
          deciding={
            runningAll ||
            (deciding !== undefined && deciding === view.entry.proposalId)
          }
          error={decisionErrors[view.entry.proposalId ?? ""]}
          onDecide={(proposal, approve) => void decide(proposal, approve)}
          running={runningAll}
          onRun={(testId) => setStartingWalkthrough({ testId })}
          failure={failureOf(view.state === "ready" ? view.testId : null)}
          sending={(failure) => sending.includes(failure.reportId)}
          readRequirement={readRequirement}
          onSendBack={(failure) => void sendBack([failure])}
          onLogBug={setLoggingBug}
        />
      ))}

      {tested.length > 0 ? (
        <ConversationCardSection label="Tested">
          <Stack spacing={1.5}>
            {tested.map(({ requirement, tests }) => (
              <Box
                key={requirementKey(requirement)}
                data-testid="tests-card-covered"
                data-requirement={requirementKey(requirement)}
                sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}
              >
                <RequirementText
                  {...textOf(requirement.featureId, requirement.requirementId)}
                  mentionConfig={mentionConfig}
                />
                {tests.map(({ view, testId }) => (
                  <CoveringTest
                    key={testId ?? entryKey(view.entry)}
                    view={view}
                    testId={testId}
                    mentionConfig={mentionConfig}
                  />
                ))}
              </Box>
            ))}
          </Stack>
        </ConversationCardSection>
      ) : null}

      {gaps.length > 0 ? (
        <ConversationCardSection label="No Test yet">
          <Stack spacing={2}>
            {gaps.map((gap) => (
              <GapRow
                key={requirementKey(gap)}
                requirementKey={requirementKey(gap)}
                {...textOf(gap.featureId, gap.requirementId)}
                reason={gap.reason}
                choices={choices}
                mentionConfig={mentionConfig}
              />
            ))}
          </Stack>
        </ConversationCardSection>
      ) : null}
      {canAnswerGaps ? <GuidanceField choices={choices} /> : null}
      {canAnswerGaps && !submitIsPrimary ? (
        <SubmitChoices choices={choices} primary={false} />
      ) : null}

      {startingWalkthrough ? (
        <StartValidationDialog
          organizationId={organizationId}
          projectId={projectId}
          target={{
            scope: ValidationLaunchContextScopeEnum.Task,
            entityId: payload.taskId,
            taskId: payload.taskId,
          }}
          preferredMachineId={codingSession?.machineId ?? null}
          session={null}
          onStarted={(session) => {
            openWalkthrough(session, startingWalkthrough.testId);
            setStartingWalkthrough(undefined);
          }}
          onClose={() => setStartingWalkthrough(undefined)}
        />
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

/** One Test that checks a requirement, by name. */
function CoveringTest({
  view,
  testId,
  mentionConfig,
}: {
  view: TestsCardView;
  /** Set when a live Test checks the requirement, whatever happens to a change to it. */
  testId: string | null;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  if (view.state !== "ready") {
    return (
      <Typography variant="body2" color="text.secondary">
        {view.state === "loading"
          ? "Loading Test…"
          : "Its Test could not be loaded."}
      </Typography>
    );
  }

  return (
    <Box
      data-testid="tests-card-covering-test"
      sx={{ display: "flex", alignItems: "center", gap: 1 }}
    >
      <Box sx={{ fontSize: "0.875rem" }}>
        <MarkdownRenderer mentionConfig={mentionConfig}>
          {testId ? `@[task:${testId}|${view.name}]` : testMention(view)}
        </MarkdownRenderer>
      </Box>
      {testId === null && view.decision === "waiting" ? (
        <Typography variant="caption" color="text.secondary">
          Waiting for approval
        </Typography>
      ) : null}
    </Box>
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
  const { startAgentSessions, takePartInApproval } = useProjectAccess();
  const kindLabel = KIND_LABEL[view.entry.kind];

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

  const { proposal } = view;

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
            {testMention(view)}
          </MarkdownRenderer>
        </Box>
        {kindLabel ? (
          <Chip size="small" variant="outlined" label={kindLabel} />
        ) : null}
        {proposal && view.decision === "waiting" ? (
          takePartInApproval && (
            <>
              <Button
                size="small"
                variant="outlined"
                data-testid="tests-card-approve"
                disabled={deciding}
                onClick={() => onDecide(proposal, true)}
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
                onClick={() => onDecide(proposal, false)}
                sx={{ color: "text.secondary" }}
              >
                Reject
              </Button>
            </>
          )
        ) : (
          <Typography
            variant="caption"
            color="text.secondary"
            data-testid="tests-card-decision"
          >
            {view.decision === "approved" ? "Approved" : "Rejected"}
          </Typography>
        )}
        {startAgentSessions && view.decision === "approved" && view.testId ? (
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
  const { startAgentSessions } = useProjectAccess();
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

  if (!startAgentSessions) {
    return null;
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
