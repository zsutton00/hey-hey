import { useTranslation } from "react-i18next";
import { entityNameKey, useEntityNames } from "../../data/hooks/useEntityNames";
import { useMemo, useState } from "react";
import { Alert, Button, Stack } from "@mui/material";
import { useProposals } from "../../data/hooks/useProposals";
import { usePathService } from "../../contexts/PathServiceContext";
import { normalizeEntityType } from "../entityTypeUtils";
import { ProposalList } from "../ProposalList";
import { FutureRevisionRowStatus } from "./FutureRevisionRowStatus";

const PAGE_SIZE = 20;

export function DependentFutures({
  organizationId,
  projectId,
  taskId,
  inVersionsTab = false,
}: {
  organizationId: string;
  projectId: string;
  taskId: string;
  inVersionsTab?: boolean;
}) {
  const { t } = useTranslation();
  const [offset, setOffset] = useState(0);
  const paths = usePathService();
  const { data, isLoading, error, pagination } = useProposals(
    organizationId,
    projectId,
    {
      completionDependencyId: taskId,
      offset,
      limit: PAGE_SIZE,
      ...(inVersionsTab && { refetchOnMount: true }),
    },
  );

  const targets = useMemo(
    () =>
      inVersionsTab
        ? data.flatMap((proposal) => {
            const entityType = normalizeEntityType(proposal.targetEntityType);
            return entityType
              ? [{ entityId: proposal.targetEntityId, entityType }]
              : [];
          })
        : [],
    [data, inVersionsTab],
  );
  const { names } = useEntityNames({ organizationId, entities: targets });

  if (error && (!inVersionsTab || data.length === 0)) {
    return <Alert severity="error">{error.message}</Alert>;
  }

  return (
    <Stack spacing={1} data-testid="dependent-futures">
      {error && <Alert severity="error">{error.message}</Alert>}
      <ProposalList
        proposals={data}
        loading={isLoading && (!inVersionsTab || data.length === 0)}
        emptyMessage={
          inVersionsTab
            ? t(
                "workItem.versionsEmpty",
                "No revisions are waiting on this item.",
              )
            : undefined
        }
        getTargetName={
          inVersionsTab
            ? (proposal) => {
                const entityType = normalizeEntityType(
                  proposal.targetEntityType,
                );
                const name = entityType
                  ? names.get(
                      entityNameKey(proposal.targetEntityId, entityType),
                    )
                  : undefined;
                return name ?? proposal.title?.trim();
              }
            : undefined
        }
        getProposalHref={(proposal) =>
          paths.proposal({ projectId, proposalId: proposal.id })
        }
        renderStatusAdornment={
          inVersionsTab
            ? (proposal) =>
                proposal.action === "VERSIONED_UPDATE" &&
                proposal.status === "APPROVED" ? (
                  <FutureRevisionRowStatus proposal={proposal} />
                ) : null
            : undefined
        }
      />
      <Stack direction="row">
        {offset > 0 && (
          <Button
            onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
          >
            Previous
          </Button>
        )}
        {pagination?.hasNext && (
          <Button onClick={() => setOffset((value) => value + PAGE_SIZE)}>
            Next
          </Button>
        )}
      </Stack>
    </Stack>
  );
}
