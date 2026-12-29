import { toOpenApiConversationId } from "../../clients/contractIdentifierAdapters";
import { Box, Typography } from "@mui/material";
import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ReviewFindingOpeningRequest } from "../../contexts/types/persistentModalRequest";
import { REVIEW_FINDING_SURFACE_ID } from "../AgentSession/surfaceSelectionMemory";
import {
  FollowOnSessionDialog,
  type FollowOnPlaceState,
} from "../FollowOnSession/FollowOnSessionDialog";
import { placeFromSession } from "../FollowOnSession/followOnPlace";
import { MarkdownRenderer } from "../shared/MarkdownRenderer";
import { log } from "../../utils/logger";
import { buildReviewFindingPrompt } from "./reviewFindingPrompt";
import { reviewFindingSubject } from "./reviewFindingSessions";
import { useReviewedSession } from "./useReviewedSession";

const TEST_ID = "review-finding-session";

/**
 * Confirms one finding before a Quick session starts on it. The person adds
 * notes and picks the model; where the session works is the reviewed session's.
 * Opening and closing it create nothing.
 */
export const ReviewFindingSessionDialog: React.FC<{
  request: ReviewFindingOpeningRequest;
  onClose: () => void;
}> = ({ request, onClose }) => {
  const { organizationId, projectId, agentSessionId, reportId } = request;
  const { t } = useTranslation();

  const reviewed = useReviewedSession({
    organizationId,
    projectId,
    agentSessionId,
  });
  const place = useMemo((): FollowOnPlaceState => {
    if (reviewed.status === "loading") {
      return { status: "loading" };
    }
    if (reviewed.status === "unavailable") {
      return { status: "unavailable" };
    }
    return {
      status: "ready",
      place: placeFromSession(reviewed, reviewed.taskName),
    };
  }, [reviewed]);
  const logContext = useMemo(
    () => ({ reportId, reviewedSessionId: agentSessionId }),
    [reportId, agentSessionId],
  );
  const reviewedConversationId =
    reviewed.status === "ready" ? reviewed.session.conversationId : null;

  return (
    <FollowOnSessionDialog
      organizationId={organizationId}
      projectId={projectId}
      copy="reviewFinding"
      testId={TEST_ID}
      surfaceId={REVIEW_FINDING_SURFACE_ID}
      ownerKey={`review-finding:${reportId}:${request.findingPosition}`}
      logEvent="review_finding"
      logContext={logContext}
      place={place}
      choices={() => null}
      itemCount={1}
      sourceCard={
        reviewedConversationId
          ? {
              kind: "REVIEW_FINDING_SESSION",
              conversationId: toOpenApiConversationId(reviewedConversationId),
              subject: reviewFindingSubject(reportId, request.findingPosition),
            }
          : undefined
      }
      onStarted={(startedSessionId) => {
        if (!reviewedConversationId) {
          log.error("ui", "review_finding.session_not_recorded", {
            code: "REVIEWED_SESSION_WITHOUT_CONVERSATION",
            reportId,
            reviewedSessionId: agentSessionId,
            agentSessionId: startedSessionId,
          });
        }
      }}
      preview={
        <Box
          data-testid={`${TEST_ID}-finding`}
          sx={{
            p: 1.5,
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            bgcolor: "action.hover",
            maxHeight: 320,
            overflowY: "auto",
          }}
        >
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: "block", mb: 0.5, fontWeight: 600 }}
          >
            {t("reviewFinding.finding")}
          </Typography>
          <MarkdownRenderer
            allowMentionEscapes
            mentionMode="minimal"
            sx={{
              fontSize: "0.875rem",
              // The finding's title reads as a title, not a page heading.
              "& h3": {
                fontSize: "1rem",
                fontWeight: 600,
                borderBottom: "none",
                mt: 0,
                pb: 0,
              },
            }}
          >
            {request.findingMarkdown}
          </MarkdownRenderer>
        </Box>
      }
      buildPrompt={(notes) =>
        buildReviewFindingPrompt({
          finding: request.findingMarkdown,
          notes,
          notesHeading: t("reviewFinding.notesHeading"),
        })
      }
      onClose={onClose}
    />
  );
};
