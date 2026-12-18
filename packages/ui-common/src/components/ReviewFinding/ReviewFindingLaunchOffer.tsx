import React from "react";
import type { ReportDto } from "../../api";
import { useModal, type ModalContextValue } from "../../contexts/ModalContext";
import { log } from "../../utils/logger";
import type { StartedSession } from "../FollowOnSession/StartedSessions";
import {
  useReviewFindingSessions,
  type UnsavedFindingSession,
} from "./reviewFindingSessions";
import { useReviewedSession } from "./useReviewedSession";

export interface SelectedFinding {
  position: number;
  markdown: string;
}

/** Opens the confirmation window for one finding. */
export type StartFindingSession = (finding: SelectedFinding) => void;

/** The sessions started from a report's findings, and where they live. */
export interface StartedFindingSessions {
  organizationId: string;
  projectId: string;
  sessionsFor: (position: number) => StartedSession[];
  /** Started sessions whose link to this finding could not be saved. */
  unsavedFor: (position: number) => UnsavedFindingSession[];
  retry: (key: string) => void;
  dismiss: (key: string) => void;
}

export interface FindingOffer {
  /** Absent where a session cannot be started from these findings. */
  startSession?: StartFindingSession;
  /** Absent where the reviewed session is not known. */
  started?: StartedFindingSessions;
}

type Children = (offer: FindingOffer) => React.ReactElement;

interface Source {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
}

/**
 * The session that saved the report, from the identity the platform stamped on
 * it. The report's linked work item is whatever its author named, so it never
 * identifies a session; a linked session that disagrees makes the source
 * uncertain.
 */
export const findReportSource = (report: ReportDto): Source | null => {
  const { organizationId, projectId, sourceExecutionId } = report;

  if (!projectId || !sourceExecutionId) {
    return null;
  }

  const linkedSessions = (report.entities ?? []).filter(
    (entity) => entity.entityType === "AGENT_SESSION",
  );

  if (
    linkedSessions.length > 0 &&
    !linkedSessions.some((entity) => entity.entityId === sourceExecutionId)
  ) {
    log.warn("conversation_viewer", "review_finding.conflicting_source", {
      reportId: report.id,
      sourceExecutionId,
      linkedSessionIds: linkedSessions.map((entity) => entity.entityId),
    });
    return null;
  }

  return { organizationId, projectId, agentSessionId: sourceExecutionId };
};

const ConfirmedOffer: React.FC<{
  report: ReportDto;
  source: Source;
  modal: ModalContextValue;
  children: Children;
}> = ({ report, source, modal, children }) => {
  const reviewed = useReviewedSession(source);
  const { sessionsFor, unsavedFor, retry, dismiss } = useReviewFindingSessions({
    ...source,
    reportId: report.id,
  });

  return children({
    startSession:
      reviewed.status === "ready"
        ? ({ position, markdown }) =>
            modal.openModal({
              type: "reviewFinding",
              organizationId: source.organizationId,
              projectId: source.projectId,
              agentSessionId: source.agentSessionId,
              reportId: report.id,
              reportTitle: report.title,
              findingPosition: position,
              findingMarkdown: markdown,
            })
        : undefined,
    started: {
      organizationId: source.organizationId,
      projectId: source.projectId,
      sessionsFor,
      unsavedFor,
      retry,
      dismiss,
    },
  });
};

/**
 * Gives a report's findings the means to start a session, only where the
 * reviewed session is known for certain and its work item supports it, and
 * the sessions already started from each finding.
 */
export const ReviewFindingLaunchOffer: React.FC<{
  report: ReportDto;
  offered: boolean;
  children: Children;
}> = ({ report, offered, children }) => {
  const modal = useModal();
  const source = offered && modal ? findReportSource(report) : null;

  if (!modal || !source) {
    return children({});
  }

  return (
    <ConfirmedOffer modal={modal} report={report} source={source}>
      {children}
    </ConfirmedOffer>
  );
};
