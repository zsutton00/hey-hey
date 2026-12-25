import { Alert, Button, CircularProgress, Link } from "@mui/material";
import React, { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import type { ProposalResponseDto, TaskResponseDto } from "../../api";
import { usePathService } from "../../contexts/PathServiceContext";
import { useProposalWorkItemTargets } from "../../data/hooks/useProposalWorkItemTargets";
import { useTestProposalRun } from "../../data/hooks/useTestProposalRun";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import {
  BUILT_IN_TEST_TYPE_KEY,
  isBuiltInTestType,
} from "../../utils/testItem";
import { useProjectAccess } from "../ProjectAccess";
import { RunTestDialog } from "../TestRun/RunTestDialog";

interface TestProposalRunProps {
  proposal: ProposalResponseDto;
  /** The Test the proposal created. */
  testId: string;
  /** Shown when there is no Test here the person can run. */
  fallback: React.ReactElement | null;
}

/**
 * What an approved Test proposal shows in place of Created: Run, then a link to
 * the run started from it. It never shows how the run went.
 */
export const TestProposalRun: React.FC<TestProposalRunProps> = ({
  proposal,
  testId,
  fallback,
}) => {
  const [running, setRunning] = useState<TaskResponseDto | null>(null);
  const handleClose = useCallback(() => setRunning(null), []);

  return (
    <>
      <RunAction
        proposal={proposal}
        testId={testId}
        fallback={fallback}
        onRun={setRunning}
      />
      {/* Beside the action, so a refused launch can still say why. */}
      {running ? (
        <RunTestDialog
          organizationId={proposal.organizationId}
          projectId={proposal.projectId}
          test={{ id: testId, name: running.name }}
          preferredServiceIds={(running.serviceRelations ?? []).map(
            ({ serviceId }) => serviceId,
          )}
          sourceProposalId={proposal.id}
          onClose={handleClose}
        />
      ) : null}
    </>
  );
};

const RunAction: React.FC<
  TestProposalRunProps & { onRun: (test: TaskResponseDto) => void }
> = ({ proposal, testId, fallback, onRun }) => {
  const { t } = useTranslation();
  const pathService = usePathService();
  const { startAgentSessions } = useProjectAccess();
  const { organizationId, projectId } = proposal;
  const startedRun = useTestProposalRun(organizationId, proposal.id);
  const testType = useWorkItemTypeByKey(
    organizationId,
    projectId,
    BUILT_IN_TEST_TYPE_KEY,
  );
  const target = useProposalWorkItemTargets({ organizationId, projectId }, [
    testId,
  ])[testId];

  if (startedRun.data) {
    return (
      <Link
        component={RouterLink}
        to={pathService.agentSession({
          projectId,
          agentSessionId: startedRun.data,
        })}
        data-testid="test-proposal-run-started-link"
        underline="always"
        variant="body2"
        sx={({ palette }) => ({
          // The main tone is too dark to read as text on a dark card.
          color: palette.mode === "dark" ? "test.light" : "test.main",
          fontWeight: 600,
          textDecorationColor: "currentcolor",
        })}
      >
        {t("testRun.started")}
      </Link>
    );
  }

  if (!startAgentSessions) {
    return fallback;
  }

  // Offering Run while the record is unreadable could start a second run.
  if (startedRun.isError) {
    return (
      <RunUnavailable
        message={t("testRun.startedUnavailable")}
        onRetry={() => void startedRun.refetch()}
      />
    );
  }

  if (target?.state === "unavailable") {
    return target.failure.notFound ? (
      fallback
    ) : (
      <RunUnavailable
        message={t("testRun.testUnavailable")}
        onRetry={target.failure.retry}
      />
    );
  }

  if (testType.error && !testType.workItemTypeSummary) {
    return (
      <RunUnavailable
        message={t("testRun.testUnavailable")}
        onRetry={() => void testType.refetch()}
      />
    );
  }

  if (
    startedRun.isPending ||
    target?.state !== "ready" ||
    (testType.isLoading && !testType.workItemTypeSummary)
  ) {
    return <CircularProgress size={20} />;
  }

  const test = target.item;
  const isRunnableTest =
    isBuiltInTestType(
      test.type,
      testType.workItemTypeSummary?.effectiveSource,
    ) && test.isTestSuite === false;
  if (!isRunnableTest) {
    return fallback;
  }

  return (
    <Button
      data-testid="test-proposal-run"
      size="small"
      variant="contained"
      color="test"
      onClick={() => onRun(test)}
    >
      {t("testRun.start")}
    </Button>
  );
};

const RunUnavailable: React.FC<{ message: string; onRetry: () => void }> = ({
  message,
  onRetry,
}) => {
  const { t } = useTranslation();

  return (
    <Alert
      severity="error"
      data-testid="test-proposal-run-unavailable"
      action={
        <Button color="inherit" size="small" onClick={onRetry}>
          {t("testRun.limitsRetry")}
        </Button>
      }
    >
      {message}
    </Alert>
  );
};
