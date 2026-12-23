import FactCheckOutlinedIcon from "@mui/icons-material/FactCheckOutlined";
import { Alert, Box, Button, Chip, Stack, Typography } from "@mui/material";
import { useQueries } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  RequirementTestsOutcome,
  type RequirementTestsCoveringTest,
  type TestsCardPayload,
} from "../../../api";
import { proposalQueryOptions } from "../../../data/collections/proposals";
import { useFeatureDocumentContent } from "../../../data/hooks/useFeatureDocumentContent";
import { useProposalWorkItemTargets } from "../../../data/hooks/useProposalWorkItemTargets";
import {
  FEATURE_REQUIREMENTS_SECTION_KEY,
  readFeatureRequirementsSection,
} from "../../../utils/featureRequirementsSection";
import { ConversationCard } from "../../Conversation/Card/ConversationCard";
import { ConversationCardSection } from "../../Conversation/Card/ConversationCardSection";
import { useProjectAccess } from "../../ProjectAccess";
import {
  MarkdownRenderer,
  type MarkdownRendererMentionConfig,
} from "../../shared/MarkdownRenderer";
import { TestRequirementCitationsSection } from "../../shared/TestRequirementCitationsSection";
import {
  GapRow,
  GuidanceField,
  SubmitChoices,
  type GapItem,
} from "./TestsCardGaps";
import {
  gapKey,
  isCoveringTest,
  liveTestIdOf,
  requirementKeysOf,
  resolveTestsCardView,
  testsCardEntries,
  type TestsCardEntry,
  type TestsCardEntryKind,
  type TestsCardGap,
  type TestsCardView,
} from "./testsCardModel";
import { TestsCardRunTest } from "./TestsCardRunTest";
import type { FieldComponentProps, FieldConfig } from "./types";
import { useIsSupersededCardCopy } from "./useIsSupersededCardCopy";
import { useTestsCardChoices } from "./useTestsCardChoices";

interface TestsCardFieldProps extends Omit<FieldComponentProps, "config"> {
  config: FieldConfig & { payload: TestsCardPayload };
}

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

/** Says what this session did to a Test; one it only found needs no label. */
const KIND_LABEL: Record<TestsCardEntryKind, string | null> = {
  new: "New",
  updated: "Updated",
  existing: null,
};

const DECISION_LABEL = {
  approved: "Approved",
  waiting: "Waiting for approval",
  rejected: "Rejected",
};

const entryKey = ({ proposalId, testId }: TestsCardEntry): string =>
  proposalId ?? testId ?? "";

/** A mention of the Test: the live one once approved, its proposal until then. */
const testMention = (
  view: Extract<TestsCardView, { state: "ready" }>,
): string =>
  view.proposal && !(view.decision === "approved" && view.testId)
    ? `@[proposal:${view.proposal.id}|${view.name}]`
    : `@[task:${view.testId}|${view.name}]`;

/**
 * The Tests that check what a coding session delivered, and the choice to test or leave each
 * requirement and Mockup that has none. Everything but identities is read live, so a decision
 * made anywhere shows here.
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
  const { changeContent } = useProjectAccess();
  const { organizationId, projectId } = context;
  const navigate = useNavigate();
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
  const liveIds = entries.flatMap((entry) => {
    const id = liveTestIdOf(entry, proposalReadOf(entry)?.data);
    return id ? [id] : [];
  });
  const listedMockups = [
    ...(payload.mockupsWithTests ?? []),
    ...(payload.mockupsWithoutTests ?? []),
  ];
  // Live Tests and Mockups are both work items, so one watch reads them.
  const liveReads = useProposalWorkItemTargets({ organizationId, projectId }, [
    ...new Set([...liveIds, ...listedMockups.map(({ mockupId }) => mockupId)]),
  ]);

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

  const featureIds = useMemo(
    () => [
      ...new Set([
        ...[
          ...(payload.requirementsWithTests ?? []),
          ...payload.requirementsWithoutTests,
          ...(payload.mockupsWithTests ?? []),
          ...(payload.mockupsWithoutTests ?? []),
        ].map(({ featureId }) => featureId),
        ...payload.unreadableFeatureIds,
      ]),
    ],
    [payload],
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
  const mockupOf = (mockupId: string) => {
    const read = liveReads[mockupId];
    return read?.state === "ready" ? read.item : undefined;
  };
  const gapItemOf = ({ kind, featureId, itemId }: TestsCardGap): GapItem => {
    if (kind === "requirement") {
      const { entry, record } = requirementOf(featureId, itemId);
      return {
        kind,
        statement: record?.statement,
        loading: entry === undefined || entry.status === "loading",
      };
    }

    const item = mockupOf(itemId);
    return {
      kind,
      mockup: item && { id: item.id, name: item.name, typeKey: item.type },
      loading: liveReads[itemId]?.state === "loading",
    };
  };

  /** The Tests on the card that still check an item. */
  const coveringCount = (tests: readonly RequirementTestsCoveringTest[]) =>
    tests.filter((test) => {
      const view = cards.find(({ entry, liveId }) =>
        isCoveringTest(test, entry, liveId),
      )?.view;
      // A proposed Test the person has since rejected no longer checks anything. An existing
      // one still does, even when they reject this session's change to it.
      const rejected =
        Boolean(test.proposalId) &&
        view?.state === "ready" &&
        view.decision === "rejected";
      return view !== undefined && !rejected;
    }).length;

  const listed: (TestsCardGap & { covered: boolean })[] = [
    ...(payload.requirementsWithTests ?? []).map(
      ({ featureId, requirementId, tests, plan }) => ({
        kind: "requirement" as const,
        featureId,
        itemId: requirementId,
        plan,
        covered: coveringCount(tests) > 0,
      }),
    ),
    ...payload.requirementsWithoutTests.map(
      ({ featureId, requirementId, reason, plan }) => ({
        kind: "requirement" as const,
        featureId,
        itemId: requirementId,
        reason,
        plan,
        covered: false,
      }),
    ),
    ...(payload.mockupsWithTests ?? []).map(
      ({ featureId, mockupId, tests, plan }) => ({
        kind: "mockup" as const,
        featureId,
        itemId: mockupId,
        plan,
        covered: coveringCount(tests) > 0,
      }),
    ),
    ...(payload.mockupsWithoutTests ?? []).map(
      ({ featureId, mockupId, reason, plan }) => ({
        kind: "mockup" as const,
        featureId,
        itemId: mockupId,
        reason,
        plan,
        covered: false,
      }),
    ),
  ];
  // Gaps: items with no Test, unless a person since said Tests aren't wanted.
  const notWanted = ({ kind, featureId, itemId }: TestsCardGap) =>
    kind === "requirement"
      ? requirementOf(featureId, itemId).record?.testsNotWanted
      : mockupOf(itemId)?.testsNotWanted;
  const gaps = listed.filter((item) => !item.covered && !notWanted(item));
  const choices = useTestsCardChoices(
    payload,
    context,
    gaps,
    (featureId) => void rereadFeature(featureId),
  );

  // Cards posted before coverage was recorded count what their own Tests say they check.
  const coveredCount = payload.requirementsWithTests
    ? listed.filter(({ covered }) => covered).length
    : new Set(
        views.flatMap((view) =>
          view.state === "ready" && view.decision !== "rejected"
            ? requirementKeysOf(view.checkedItems)
            : [],
        ),
      ).size;

  // The Test whose Run dialog is open.
  const [running, setRunning] = useState<{ testId: string; name: string }>();
  const runningItem = running ? liveReads[running.testId] : undefined;

  const testCount = views.length;
  const hasOwnTests =
    payload.testsAdded.length + payload.testsUpdated.length > 0;
  const testsLead = `${plural(testCount, "Test")} check${testCount === 1 ? "s" : ""} this work.`;
  const gapCount = plural(gaps.length, "item");
  const has = gaps.length === 1 ? "has" : "have";
  const lead =
    gaps.length === 0
      ? testCount === 0
        ? "Nothing is waiting for a Test."
        : testsLead
      : hasOwnTests
        ? `${testsLead} ${gapCount} still ${has} none.`
        : `${gapCount} ${has} no Test. Choose the ones you want tested.`;
  const canAnswerGaps = changeContent && choices.hasOpen;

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
            label={`${coveredCount} of ${coveredCount + gaps.length} items covered`}
          />
        </>
      }
      lead={lead}
      footer={
        canAnswerGaps
          ? { content: <SubmitChoices choices={choices} /> }
          : undefined
      }
    >
      {payload.outcome === RequirementTestsOutcome.Failed ? (
        <Alert severity="warning" data-testid="tests-card-drafting-failed">
          Reading or drafting the Tests did not finish, so some items may be
          listed as having no Test.
        </Alert>
      ) : null}

      {views.map((view) => (
        <TestSection
          key={entryKey(view.entry)}
          view={view}
          mentionConfig={mentionConfig}
          onRun={setRunning}
        />
      ))}

      {gaps.length > 0 ? (
        <ConversationCardSection label="No Test yet">
          <Stack spacing={2.5}>
            {gaps.map((gap) => (
              <GapRow
                key={gapKey(gap)}
                gapKey={gapKey(gap)}
                featureId={gap.featureId}
                featureName={features.get(gap.featureId)?.data?.name}
                item={gapItemOf(gap)}
                reason={gap.reason}
                plan={gap.plan}
                choices={choices}
                organizationId={organizationId}
                projectId={projectId}
                mentionConfig={mentionConfig}
              />
            ))}
          </Stack>
        </ConversationCardSection>
      ) : null}
      {canAnswerGaps ? <GuidanceField choices={choices} /> : null}

      {running && runningItem?.state === "ready" ? (
        <TestsCardRunTest
          key={running.testId}
          organizationId={organizationId}
          projectId={projectId}
          test={{ id: running.testId, name: running.name }}
          preferredServiceIds={(runningItem.item.serviceRelations ?? []).map(
            ({ serviceId }) => serviceId,
          )}
          onClose={() => setRunning(undefined)}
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
  onRun,
}: {
  view: TestsCardView;
  mentionConfig: MarkdownRendererMentionConfig;
  onRun: (test: { testId: string; name: string }) => void;
}) {
  const { startAgentSessions } = useProjectAccess();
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

  const { testId, name } = view;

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
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="tests-card-decision"
        >
          {DECISION_LABEL[view.decision]}
        </Typography>
        {startAgentSessions && view.decision === "approved" && testId ? (
          <Button
            size="small"
            variant="outlined"
            data-testid="tests-card-run-test"
            onClick={() => onRun({ testId, name })}
            sx={{
              borderColor: "var(--card-main)",
              color: "var(--card-main)",
            }}
          >
            Run test
          </Button>
        ) : null}
      </Stack>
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
