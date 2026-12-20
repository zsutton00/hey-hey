import { KEYS } from "@hey-hey/ui-common/i18n";
import { WebPathService } from "@hey-hey/ui-common/services";
import { Alert, Link, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import { useServiceTestingRelationships } from "./useServiceTestingRelationships";

interface Props {
  organizationId: string;
  projectId: string;
  serviceId: string;
  serviceName: string;
}

export function ServiceTestingRelationships({
  organizationId,
  projectId,
  serviceId,
  serviceName,
}: Props) {
  const { t } = useTranslation();
  const labels = KEYS.services.testing;
  const relationships = useServiceTestingRelationships(
    organizationId,
    projectId,
    serviceId,
  );
  const edges = relationships.data ?? [];
  const groups = [
    { label: labels.testedBy, outgoing: true },
    { label: labels.tests, outgoing: false },
  ];
  const hasAny = edges.length > 0;

  return (
    <Stack
      spacing={1.5}
      sx={{ mt: 3 }}
      data-testid="service-testing-relationships"
    >
      {relationships.isError && (
        <Alert severity="error">{t(labels.loadError)}</Alert>
      )}
      {groups.map(({ label, outgoing }) => {
        const items = edges.filter((edge) =>
          outgoing
            ? edge.sourceNodeId === serviceId
            : edge.targetNodeId === serviceId &&
              edge.sourceNodeId !== serviceId,
        );
        if (!outgoing && items.length === 0) {
          return null;
        }
        return (
          <Stack key={label} spacing={1}>
            <Typography variant="h6">{t(label)}</Typography>
            {outgoing && !hasAny && relationships.isSuccess && (
              <Typography
                color="text.secondary"
                data-testid="service-testing-empty"
              >
                {t(labels.empty)}
              </Typography>
            )}
            {items.map((edge) => {
              const id = outgoing ? edge.targetNodeId : edge.sourceNodeId;
              const name =
                id === serviceId
                  ? serviceName
                  : outgoing
                    ? edge.targetNodeName
                    : edge.sourceNodeName;
              return (
                <Stack
                  key={edge.id}
                  spacing={0.5}
                  data-testid="service-testing-relationship"
                >
                  {name ? (
                    <Link
                      component={RouterLink}
                      to={WebPathService.service({ projectId, serviceId: id })}
                      sx={{ fontWeight: "bold" }}
                    >
                      {name}
                    </Link>
                  ) : (
                    <Typography>{t(labels.unavailableService)}</Typography>
                  )}
                  <Typography sx={{ whiteSpace: "pre-wrap" }}>
                    {edge.reasoning}
                  </Typography>
                </Stack>
              );
            })}
          </Stack>
        );
      })}
      <Typography
        variant="body2"
        color="text.secondary"
        data-testid="service-testing-note"
      >
        {t(labels.note)}
      </Typography>
    </Stack>
  );
}
