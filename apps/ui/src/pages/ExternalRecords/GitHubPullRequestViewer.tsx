import type { GitHubPullRequestCurrentSource } from "@hey-hey/contracts/api";
import { Box, Chip, Divider, Stack, Typography } from "@mui/material";
import React from "react";
import { formatObservedAt } from "./externalRecordLabels";

export interface GitHubPullRequestViewerProps {
  source: GitHubPullRequestCurrentSource;
}

const stateLabel = (source: GitHubPullRequestCurrentSource): string => {
  if (source.merged) {
    return "Merged";
  }
  if (source.state === "CLOSED") {
    return "Closed";
  }
  return source.draft ? "Draft" : "Open";
};

const stateColor = (
  source: GitHubPullRequestCurrentSource,
): "secondary" | "default" | "success" => {
  if (source.merged) {
    return "secondary";
  }
  return source.state === "CLOSED" ? "default" : "success";
};

const shortSha = (sha: string): string => sha.slice(0, 7);

interface FactProps {
  label: string;
  testId: string;
  children: React.ReactNode;
}

const Fact: React.FC<FactProps> = ({ label, testId, children }) => (
  <Box data-testid={testId} sx={{ minWidth: 0 }}>
    <Typography color="text.secondary" variant="overline">
      {label}
    </Typography>
    <Typography sx={{ overflowWrap: "anywhere" }} variant="body2">
      {children}
    </Typography>
  </Box>
);

/**
 * Current GitHub pull request details. Title and body are provider-owned,
 * untrusted text: they render as plain text and are never parsed as HTML or
 * Markdown.
 */
export const GitHubPullRequestViewer: React.FC<
  GitHubPullRequestViewerProps
> = ({ source }) => {
  const body = source.body?.trim() ?? "";

  return (
    <Stack data-testid="github-pull-request-viewer" spacing={2}>
      <Stack spacing={1}>
        <Typography color="text.secondary" variant="caption">
          {`GitHub pull request · ${source.repositoryName} #${source.pullRequestNumber}`}
        </Typography>
        <Typography
          component="h2"
          data-testid="github-pull-request-title"
          sx={{ overflowWrap: "anywhere" }}
          variant="h6"
        >
          {source.title}
        </Typography>
        <Box>
          <Chip
            color={stateColor(source)}
            data-testid="github-pull-request-state"
            label={stateLabel(source)}
            size="small"
          />
        </Box>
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
        <Fact label="Author" testId="github-pull-request-author">
          {source.authorLogin}
        </Fact>
        <Fact label="Branch" testId="github-pull-request-branches">
          {`${source.headBranch} → ${source.baseBranch}`}
        </Fact>
        <Fact label="Head commit" testId="github-pull-request-head">
          {shortSha(source.headSha)}
        </Fact>
        {source.merged ? (
          <Fact label="Merged" testId="github-pull-request-merged">
            {[
              source.mergedByLogin ? `by ${source.mergedByLogin}` : null,
              source.mergedAt ? formatObservedAt(source.mergedAt) : null,
              source.mergeCommitSha
                ? `as ${shortSha(source.mergeCommitSha)}`
                : null,
            ]
              .filter(Boolean)
              .join(" · ") || "Yes"}
          </Fact>
        ) : null}
        {!source.merged && source.closedAt ? (
          <Fact label="Closed" testId="github-pull-request-closed">
            {formatObservedAt(source.closedAt)}
          </Fact>
        ) : null}
        <Fact label="Opened" testId="github-pull-request-created">
          {formatObservedAt(source.createdAt)}
        </Fact>
        <Fact label="Updated at source" testId="github-pull-request-updated">
          {formatObservedAt(source.updatedAt)}
        </Fact>
        <Fact label="Repository" testId="github-pull-request-repository">
          {source.repositoryName}
        </Fact>
      </Box>

      <Divider />

      <Stack spacing={1}>
        <Typography component="h3" variant="subtitle1">
          Pull request summary
        </Typography>
        {body.length > 0 ? (
          <Typography
            component="div"
            data-testid="github-pull-request-body"
            sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
            variant="body2"
          >
            {source.body}
          </Typography>
        ) : (
          <Typography
            color="text.secondary"
            data-testid="github-pull-request-body-empty"
            variant="body2"
          >
            No description was provided on GitHub.
          </Typography>
        )}
      </Stack>
    </Stack>
  );
};
