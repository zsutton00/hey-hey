import type { GitHubIssueCurrentSource } from "@hey-hey/contracts/api";
import { Box, Chip, Divider, Stack, Typography } from "@mui/material";
import React from "react";
import { ExternalRecordFact as Fact } from "./ExternalRecordFact";
import { formatObservedAt } from "./externalRecordLabels";

export interface GitHubIssueViewerProps {
  source: GitHubIssueCurrentSource;
}

/** GitHub's reason, such as `not_planned`, as words. */
const stateLabel = ({
  state,
  stateReason,
}: GitHubIssueCurrentSource): string => {
  const label = state === "OPEN" ? "Open" : "Closed";
  return stateReason ? `${label} · ${stateReason.replace(/_/g, " ")}` : label;
};

/**
 * Current GitHub issue details. Title, body and labels are provider-owned,
 * untrusted text: they render as plain text and are never parsed as HTML or
 * Markdown.
 */
export const GitHubIssueViewer: React.FC<GitHubIssueViewerProps> = ({
  source,
}) => {
  const body = source.body?.trim() ?? "";

  return (
    <Stack data-testid="github-issue-viewer" spacing={2}>
      <Stack spacing={1}>
        <Typography color="text.secondary" variant="caption">
          {`GitHub issue · ${source.repositoryName} #${source.issueNumber}`}
        </Typography>
        <Typography
          component="h2"
          data-testid="github-issue-title"
          sx={{ overflowWrap: "anywhere" }}
          variant="h6"
        >
          {source.title}
        </Typography>
        <Stack direction="row" flexWrap="wrap" gap={1}>
          <Chip
            color={source.state === "OPEN" ? "success" : "default"}
            data-testid="github-issue-state"
            label={stateLabel(source)}
            size="small"
          />
          {source.labels.map((label) => (
            <Chip
              data-testid="github-issue-label"
              key={label}
              label={label}
              size="small"
              variant="outlined"
            />
          ))}
        </Stack>
      </Stack>

      <Box
        sx={{
          display: "grid",
          gap: 2,
          gridTemplateColumns: {
            xs: "1fr",
            sm: "repeat(2, minmax(0, 1fr))",
            lg: "repeat(3, minmax(0, 1fr))",
          },
        }}
      >
        <Fact label="Author" testId="github-issue-author">
          {source.authorLogin}
        </Fact>
        <Fact label="Assignees" testId="github-issue-assignees">
          {source.assigneeLogins.join(", ") || "None"}
        </Fact>
        <Fact label="Comments" testId="github-issue-comments">
          {source.commentCount}
        </Fact>
        <Fact label="Opened" testId="github-issue-created">
          {formatObservedAt(source.createdAt)}
        </Fact>
        <Fact label="Updated at source" testId="github-issue-updated">
          {formatObservedAt(source.updatedAt)}
        </Fact>
        {source.closedAt ? (
          <Fact label="Closed" testId="github-issue-closed">
            {formatObservedAt(source.closedAt)}
          </Fact>
        ) : null}
      </Box>

      <Divider />

      <Stack spacing={1}>
        <Typography component="h3" variant="subtitle1">
          Issue description
        </Typography>
        {body.length > 0 ? (
          <Typography
            component="div"
            data-testid="github-issue-body"
            sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
            variant="body2"
          >
            {source.body}
          </Typography>
        ) : (
          <Typography
            color="text.secondary"
            data-testid="github-issue-body-empty"
            variant="body2"
          >
            No description was provided on GitHub.
          </Typography>
        )}
      </Stack>
    </Stack>
  );
};
