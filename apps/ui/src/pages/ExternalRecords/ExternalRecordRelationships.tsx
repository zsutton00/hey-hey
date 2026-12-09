import {
  describeRequestFailure,
  useTopologyEntityGraph,
} from "@hey-hey/ui-common/data";
import { getPathService } from "@hey-hey/ui-common/services";
import { buildEntityHref } from "@hey-hey/ui-common/utils";
import { logger } from "../../utils/logger";
import {
  Alert,
  Button,
  Link,
  List,
  ListItem,
  Skeleton,
  Stack,
  Typography,
} from "@mui/material";
import React, { useEffect, useMemo } from "react";
import { Link as RouterLink } from "react-router-dom";

export interface ExternalRecordRelationshipsProps {
  organizationId: string;
  projectId: string;
  externalRecordId: string;
}

const humanizeType = (entityType: string): string =>
  entityType
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

/**
 * Hey Hey entities one hop from the External Record, read from the existing
 * project graph. Optional: its states never block the viewer or conversation.
 */
export const ExternalRecordRelationships: React.FC<
  ExternalRecordRelationshipsProps
> = ({ organizationId, projectId, externalRecordId }) => {
  const graph = useTopologyEntityGraph(
    organizationId,
    projectId,
    externalRecordId,
    { depth: 1 },
  );

  const neighbors = useMemo(
    () => graph.nodes.filter((node) => !node.isSeed && node.pathDepth <= 1),
    [graph.nodes],
  );

  useEffect(() => {
    if (!graph.error) {
      return;
    }
    logger.warn("data_hooks", "External Record relationships read failed", {
      operation: "getTopologyEntityGraph.externalRecord",
      organizationId,
      projectId,
      externalRecordId,
      ...describeRequestFailure(graph.error),
    });
    // One log per settled failure; the scope travels with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph.error]);

  const pathService = getPathService();

  return (
    <Stack data-testid="external-record-relationships" spacing={1}>
      <Typography component="h3" variant="subtitle1">
        Related Hey Hey entities
      </Typography>

      {graph.isLoading || (!graph.isFetched && !graph.error) ? (
        <Stack data-testid="external-record-relationships-loading" spacing={1}>
          <Skeleton height={28} variant="rounded" />
          <Skeleton height={28} variant="rounded" />
        </Stack>
      ) : null}

      {graph.error ? (
        <Alert
          action={
            <Button
              color="inherit"
              data-testid="external-record-relationships-retry"
              onClick={() => void graph.refetch()}
              size="small"
            >
              Retry
            </Button>
          }
          data-testid="external-record-relationships-error"
          severity="warning"
        >
          Related entities could not be loaded.
        </Alert>
      ) : null}

      {graph.isReady && neighbors.length === 0 ? (
        <Typography
          color="text.secondary"
          data-testid="external-record-relationships-empty"
          variant="body2"
        >
          No Hey Hey entities are linked to this record yet.
        </Typography>
      ) : null}

      {graph.isReady && neighbors.length > 0 ? (
        <List dense disablePadding>
          {neighbors.map((node) => {
            const typeLabel = humanizeType(node.entityType);
            const href = buildEntityHref(pathService, projectId, {
              entityType: node.entityType,
              entityId: node.entityId,
            });
            const text = node.title
              ? `${typeLabel} · ${node.title}`
              : typeLabel;

            return (
              <ListItem
                data-entity-id={node.entityId}
                data-entity-type={node.entityType}
                data-testid="external-record-related-entity"
                disableGutters
                key={node.id}
              >
                {href ? (
                  <Link
                    component={RouterLink}
                    sx={{ overflowWrap: "anywhere" }}
                    to={href}
                  >
                    {text}
                  </Link>
                ) : (
                  <Typography sx={{ overflowWrap: "anywhere" }} variant="body2">
                    {text}
                  </Typography>
                )}
              </ListItem>
            );
          })}
        </List>
      ) : null}
    </Stack>
  );
};
