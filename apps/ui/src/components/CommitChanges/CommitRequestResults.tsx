import { useTranslation } from "react-i18next";
import {
  Alert,
  Box,
  Chip,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import {
  ProjectChangeCommitRequestCommitOriginEnum,
  ProjectChangeCommitRequestStatusEnum,
  type ProjectChangeCommitEntityRef,
  type ProjectChangeCommitRequest,
} from "@hey-hey/ui-common/api";
import { CommitAgentProgress } from "./CommitAgentProgress";
import { CommitLeftUncommittedList } from "./CommitLeftUncommittedList";
import { CommitUnlinkedList } from "./CommitUnlinkedList";

const SHORT_HASH_LENGTH = 8;
/** The table scrolls inside this height so what follows it stays in view. */
const COMMIT_TABLE_MAX_HEIGHT = 280;

export interface CommitRequestResultsProps {
  organizationId: string;
  projectId: string;
  request: ProjectChangeCommitRequest;
  machineName: string;
  placeLabel: string;
}

/** What one commit request committed, linked, and left, as far as it has got. */
export function CommitRequestResults({
  organizationId,
  projectId,
  request,
  machineName,
  placeLabel,
}: CommitRequestResultsProps) {
  const { t } = useTranslation();
  const running =
    request.status === ProjectChangeCommitRequestStatusEnum.Running;
  const failed = request.status === ProjectChangeCommitRequestStatusEnum.Failed;

  const renderRefs = (
    kind: "task" | "session",
    refs: readonly ProjectChangeCommitEntityRef[],
  ) =>
    refs.map((ref) => (
      <Typography key={`${kind}:${ref.id}`} variant="body2">
        <Chip
          size="small"
          label={t(`changes.commitAgent.tag.${kind}`)}
          sx={{ mr: 0.5, height: 18 }}
        />
        {ref.title ?? ref.id}
      </Typography>
    ));

  return (
    <Stack spacing={1.5} data-testid="commit-request-results">
      <Typography variant="body2" color="text.secondary">
        {t("changes.commitAgent.resultsSummary", {
          machine: machineName,
          place: placeLabel,
          commits: t("changes.commitAgent.commitCount", {
            count: request.commits.length,
          }),
        })}
      </Typography>
      {running ? (
        <CommitAgentProgress
          organizationId={organizationId}
          projectId={projectId}
          agentSessionId={request.agentSessionId}
          startedAt={request.createdAt}
        />
      ) : null}
      {failed ? (
        <Alert severity="error" data-testid="commit-request-failed">
          {request.reason ?? t("changes.commitAgent.failed")}
        </Alert>
      ) : null}

      {request.commits.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {t(
            request.status === ProjectChangeCommitRequestStatusEnum.Done
              ? "changes.commitAgent.noCommits"
              : "changes.commitAgent.noCommitsYet",
          )}
        </Typography>
      ) : (
        <Box
          data-testid="commit-result-table-scroll"
          sx={{
            maxHeight: COMMIT_TABLE_MAX_HEIGHT,
            overflowY: "auto",
            flexShrink: 0,
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
          }}
        >
          <Table size="small" stickyHeader data-testid="commit-result-table">
            <TableHead>
              <TableRow>
                <TableCell>{t("changes.commitAgent.column.commit")}</TableCell>
                <TableCell>
                  {t("changes.commitAgent.column.attribution")}
                </TableCell>
                <TableCell>{t("changes.commitAgent.column.records")}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {request.commits.map((commit) => {
                const attributed =
                  commit.tasks.length > 0 || commit.agentSessions.length > 0;
                return (
                  <TableRow
                    key={`${commit.reportId}:${commit.hash}`}
                    data-testid="commit-result-row"
                  >
                    <TableCell>
                      <Typography
                        component="code"
                        variant="body2"
                        sx={{ fontFamily: "monospace", mr: 1 }}
                      >
                        {commit.hash.slice(0, SHORT_HASH_LENGTH)}
                      </Typography>
                      {commit.subject}
                      {commit.origin ===
                      ProjectChangeCommitRequestCommitOriginEnum.Existing ? (
                        <Chip
                          size="small"
                          color="success"
                          label={t("changes.commitAgent.alreadyInHistory")}
                          sx={{ ml: 1 }}
                          data-testid="commit-result-existing"
                        />
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {attributed ? (
                        <>
                          {renderRefs("task", commit.tasks)}
                          {renderRefs("session", commit.agentSessions)}
                        </>
                      ) : (
                        <Typography variant="body2" color="text.secondary">
                          {t("changes.commitAgent.noMatch")}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell>
                      {t("changes.commitAgent.recordsCleared", {
                        count: commit.implementReportIds.length,
                      })}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Box>
      )}

      <CommitUnlinkedList records={request.unlinkedRecords} />

      <CommitLeftUncommittedList items={request.leftUncommitted} />

      {request.refusedCommands && request.refusedCommands.length > 0 ? (
        <Stack
          spacing={0.75}
          data-testid="commit-refused-commands"
          sx={{ maxHeight: 240, overflowY: "auto" }}
        >
          <Typography variant="subtitle2">
            {t("changes.commitAgent.refused.heading")}
          </Typography>
          {request.refusedCommands.map((refused, index) => (
            <Stack
              key={`${index}:${refused.command}`}
              data-testid="commit-refused-command"
            >
              <Typography
                component="code"
                variant="body2"
                sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
              >
                {refused.command}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {t("changes.commitAgent.refused.reason", {
                  reason: refused.reason,
                })}
              </Typography>
            </Stack>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
}
