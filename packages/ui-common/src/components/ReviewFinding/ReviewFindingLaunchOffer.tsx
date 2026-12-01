import React from "react";
import type { ReportDto } from "../../api";
import { useModal, type ModalContextValue } from "../../contexts/ModalContext";
import { log } from "../../utils/logger";
import { useReviewedSession } from "./useReviewedSession";

export interface SelectedFinding {
  position: number;
  markdown: string;
}

/** Opens the confirmation window for one finding. */
export type StartFindingSession = (finding: SelectedFinding) => void;

type Children = (startSession?: StartFindingSession) => React.ReactElement;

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

  return children(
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
  );
};

/**
 * Gives a report's findings the means to start a session, only where the
 * reviewed session is known for certain and its work item supports it.
 */
export const ReviewFindingLaunchOffer: React.FC<{
  report: ReportDto;
  offered: boolean;
  children: Children;
}> = ({ report, offered, children }) => {
  const modal = useModal();
  const source = offered && modal ? findReportSource(report) : null;

  if (!modal || !source) {
    return children();
  }

  return (
    <ConfirmedOffer modal={modal} report={report} source={source}>
      {children}
    </ConfirmedOffer>
  );
};
