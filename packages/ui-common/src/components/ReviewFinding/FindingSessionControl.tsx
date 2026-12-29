import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { Button, Divider, IconButton, Menu, MenuItem } from "@mui/material";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { usePathService } from "../../contexts";
import { StartCodingSessionIcon } from "../../utils/icons/StartCodingSession";
import { DiscussCircleControl } from "../Conversation/Card";
import {
  OpenSessionControl,
  openSessionButtonSx,
} from "../Conversation/Card/OpenSessionControl";
import {
  StartedSessionMenuItem,
  type StartedSession,
} from "../FollowOnSession/StartedSessions";

export interface FindingSessionControlProps {
  organizationId?: string;
  projectId?: string;
  /** Sessions started from the finding, newest first. */
  sessions: readonly StartedSession[];
  /** Opens the confirmation window; absent where none can be started. */
  onStartSession?: () => void;
}

/**
 * A finding's one inline control: the start icon until a session exists, then
 * "Open session" with the choice to start another.
 */
export const FindingSessionControl: React.FC<FindingSessionControlProps> = ({
  organizationId,
  projectId,
  sessions,
  onStartSession,
}) => {
  const { t } = useTranslation();
  const paths = usePathService();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [latest] = sessions;

  if (!latest || !organizationId || !projectId) {
    return onStartSession ? (
      <DiscussCircleControl
        Icon={StartCodingSessionIcon}
        label={t("reviewFinding.start")}
        testId="review-finding-start-session"
        onDiscuss={onStartSession}
      />
    ) : null;
  }

  const hasSeveral = sessions.length > 1;
  const openMenu = (event: React.MouseEvent<HTMLElement>) =>
    setAnchor(event.currentTarget);
  const startAnother = onStartSession ? (
    <MenuItem
      data-testid="review-finding-start-another"
      onClick={() => {
        setAnchor(null);
        onStartSession();
      }}
    >
      {t("reviewFinding.startAnother")}
    </MenuItem>
  ) : null;

  return (
    <>
      {hasSeveral ? (
        <Button
          aria-expanded={anchor ? true : undefined}
          aria-haspopup="menu"
          data-testid="review-finding-open-session"
          endIcon={<ExpandMoreIcon />}
          onClick={openMenu}
          size="small"
          sx={openSessionButtonSx}
        >
          {t("reviewFinding.openSession")}
        </Button>
      ) : (
        <>
          <OpenSessionControl
            label={t("reviewFinding.openSession")}
            testId="review-finding-open-session"
            to={paths.agentSession({
              projectId,
              agentSessionId: latest.agentSessionId,
            })}
          />
          {startAnother ? (
            <IconButton
              aria-expanded={anchor ? true : undefined}
              aria-haspopup="menu"
              aria-label={t("reviewFinding.moreActions")}
              data-testid="review-finding-session-actions"
              onClick={openMenu}
              size="small"
              sx={{ verticalAlign: "middle" }}
            >
              <ExpandMoreIcon fontSize="small" />
            </IconButton>
          ) : null}
        </>
      )}
      <Menu
        anchorEl={anchor}
        data-testid="review-finding-sessions"
        onClose={() => setAnchor(null)}
        open={anchor !== null}
        slotProps={{ list: { "aria-label": t("reviewFinding.startedMenu") } }}
      >
        {hasSeveral
          ? sessions.map((session) => (
              <StartedSessionMenuItem
                key={session.agentSessionId}
                organizationId={organizationId}
                projectId={projectId}
                session={session}
                testId="review-finding-started-session"
              />
            ))
          : null}
        {hasSeveral && startAnother ? <Divider /> : null}
        {startAnother}
      </Menu>
    </>
  );
};
