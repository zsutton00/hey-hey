import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { Button, Link, Menu, MenuItem, Typography } from "@mui/material";
import type { SvgIconProps } from "@mui/material";
import { formatDistanceToNow } from "date-fns";
import { useState } from "react";
import type React from "react";
import { usePathService } from "../../contexts";
import { useAgentSession } from "../../data/hooks/useAgentSession";

/** A session someone started from an item, as its decision recorded it. */
export interface StartedSession {
  agentSessionId: string;
  startedAt: string | null;
}

export interface StartedSessionsProps {
  organizationId: string;
  projectId: string;
  /** Newest first; nothing is shown when empty. */
  sessions: readonly StartedSession[];
  Icon: React.ComponentType<SvgIconProps>;
  labels: {
    /** Before the link when there is one session, e.g. "Discussed". */
    started: string;
    /** The link to the one session. */
    open: string;
    /** The menu button when there are several. */
    startedTimes: (count: number) => string;
    /** The accessible name of the menu. */
    menu: string;
  };
  testIds: {
    indicator: string;
    open: string;
    menu: string;
    item: string;
  };
}

export function StartedSessionMenuItem({
  organizationId,
  projectId,
  session: { agentSessionId, startedAt },
  testId,
}: {
  organizationId: string;
  projectId: string;
  session: StartedSession;
  testId: string;
}) {
  const pathService = usePathService();
  const { agentSession, isLoading, error } = useAgentSession(
    organizationId,
    projectId,
    agentSessionId,
  );
  const title =
    agentSession?.title ||
    (isLoading
      ? "Loading session…"
      : error
        ? "Session unavailable"
        : "Untitled session");

  return (
    <MenuItem
      component="a"
      href={pathService.agentSession({ projectId, agentSessionId })}
      data-testid={testId}
      data-agent-session-id={agentSessionId}
    >
      {startedAt
        ? `${title} · ${formatDistanceToNow(new Date(startedAt), { addSuffix: true })}`
        : title}
    </MenuItem>
  );
}

/**
 * Shows that sessions were started from an item and opens them: one session
 * opens directly, several offer a choice.
 */
export function StartedSessions({
  organizationId,
  projectId,
  sessions,
  Icon,
  labels,
  testIds,
}: StartedSessionsProps) {
  const pathService = usePathService();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [only] = sessions;

  if (!only) {
    return null;
  }

  if (sessions.length === 1) {
    return (
      <Typography
        variant="body2"
        data-testid={testIds.indicator}
        data-count={1}
        sx={{ display: "flex", alignItems: "center", gap: 0.5, mt: 1 }}
      >
        <Icon fontSize="inherit" />
        {labels.started} ·{" "}
        <Link
          href={pathService.agentSession({
            projectId,
            agentSessionId: only.agentSessionId,
          })}
          data-testid={testIds.open}
        >
          {labels.open}
        </Link>
      </Typography>
    );
  }

  return (
    <>
      <Button
        size="small"
        color="inherit"
        startIcon={<Icon />}
        endIcon={<ExpandMoreIcon />}
        onClick={(event) => setAnchor(event.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={anchor ? true : undefined}
        sx={{ mt: 1, minWidth: 0, px: 1 }}
        data-testid={testIds.indicator}
        data-count={sessions.length}
      >
        {labels.startedTimes(sessions.length)}
      </Button>
      <Menu
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        slotProps={{ list: { "aria-label": labels.menu } }}
        data-testid={testIds.menu}
      >
        {sessions.map((session) => (
          <StartedSessionMenuItem
            key={session.agentSessionId}
            organizationId={organizationId}
            projectId={projectId}
            session={session}
            testId={testIds.item}
          />
        ))}
      </Menu>
    </>
  );
}
