import type { WorkItemTypeListingDefinitionDto } from "@hey-hey/contracts/api";
import {
  EntityIcon,
  EntityNodeStatusChip,
  FeaturePicker,
} from "@hey-hey/ui-common/components";
import { useServices, useWorkItems } from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";
import { Box, ListItemText, Stack, TextField } from "@mui/material";
import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getTypeSpecificFilters } from "./Explorer/ExplorerWorkItemQuery";
import { WORK_ITEM_TYPE_KEYS } from "../types/workItemTypes";
import { QuickAccessLinkRow } from "./QuickAccess/QuickAccessLinkRow";
import { QuickAccessList } from "./QuickAccess/QuickAccessList";
import { QuickAccessPageLink } from "./QuickAccess/QuickAccessPageLink";
import { getWorkItemSectionPath } from "../utils/workItemSectionPath";

export type SearchBrowseTarget =
  | {
      kind: "work-item";
      typeKey: string;
      label: string;
      definition: WorkItemTypeListingDefinitionDto;
      /** List items under a parent too, not only the top level. */
      includeNested?: boolean;
    }
  | { kind: "services"; label: string };

interface BrowseRow {
  id: string;
  name: string;
  href: string;
  status?: string;
  updatedAt?: string;
}

const getWorkItemHref = (
  typeKey: string,
  projectId: string,
  id: string,
): string => {
  if (typeKey === "PLAN") {
    return `/projects/${projectId}/plans/${id}`;
  }

  return WebPathService.task({ projectId, taskId: id });
};

interface BrowseListProps {
  organizationId: string;
  projectId: string;
  target: SearchBrowseTarget;
  onNavigated: () => void;
  /** A control beside the title filter, stacked above it on phones. */
  filterAdornment?: React.ReactNode;
}

const useBrowseRows = (
  organizationId: string,
  projectId: string,
  target: SearchBrowseTarget,
): { rows: BrowseRow[]; isLoading: boolean; error: unknown } => {
  const isService = target.kind === "services";
  const typeKey = target.kind === "work-item" ? target.typeKey : "";
  const includeNested = target.kind === "work-item" && target.includeNested;

  const workItems = useWorkItems(organizationId, "task", projectId, undefined, {
    ...(includeNested ? {} : getTypeSpecificFilters(typeKey)),
    // The read is capped, so the server must pick the latest ones.
    sortBy: "updatedAt",
    sortDir: "desc",
    enabled: !isService,
    taskType: typeKey,
    websocketsEnabled: false,
  });
  const services = useServices(organizationId, {
    projectId,
    enabled: isService,
  });

  return useMemo(() => {
    if (isService) {
      return {
        rows: services.services
          .map((service) => ({
            id: service.id,
            name: service.name,
            href: `/projects/${projectId}/services/${service.id}`,
            status: service.status,
            updatedAt: service.updatedAt,
          }))
          .sort(compareRows),
        isLoading: services.isLoading,
        error: services.error,
      };
    }

    return {
      rows: workItems.workItems
        .filter((item) => item.type === typeKey)
        .map((item) => ({
          id: item.id,
          name: item.name,
          href: getWorkItemHref(typeKey, projectId, item.id),
          status: item.status,
          updatedAt: item.updatedAt,
        }))
        .sort(compareRows),
      isLoading: workItems.isLoading,
      error: workItems.error,
    };
  }, [isService, projectId, services, typeKey, workItems]);
};

const compareRows = (a: BrowseRow, b: BrowseRow): number =>
  (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");

export const BrowseList: React.FC<BrowseListProps> = ({
  organizationId,
  projectId,
  target,
  onNavigated,
  filterAdornment,
}) => {
  const [filter, setFilter] = useState("");
  const { rows, isLoading, error } = useBrowseRows(
    organizationId,
    projectId,
    target,
  );

  const normalizedFilter = filter.trim().toLowerCase();
  const visibleRows = normalizedFilter
    ? rows.filter((row) => row.name.toLowerCase().includes(normalizedFilter))
    : rows;

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
      data-testid="search-browse-list"
      data-browse-target={target.label}
    >
      <Stack direction={{ xs: "column", sm: "row" }} gap={1.5}>
        {filterAdornment}
        <TextField
          size="small"
          fullWidth
          autoFocus
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={`Filter ${target.label.toLowerCase()} by title`}
          slotProps={{
            htmlInput: {
              "aria-label": `Filter ${target.label} by title`,
              "data-testid": "search-browse-filter",
            },
          }}
        />
      </Stack>
      <Box sx={{ flex: 1, overflow: "auto", mt: 1 }}>
        <QuickAccessList
          isLoading={isLoading}
          errorMessage={
            error ? `Could not load ${target.label.toLowerCase()}.` : null
          }
          emptyMessage={
            visibleRows.length > 0
              ? null
              : normalizedFilter
                ? `No ${target.label.toLowerCase()} match “${filter.trim()}”.`
                : `No ${target.label.toLowerCase()} yet.`
          }
        >
          {visibleRows.map((row) => (
            <QuickAccessLinkRow
              key={row.id}
              itemId={row.id}
              testId="search-browse-row"
              href={row.href}
              onNavigated={onNavigated}
              preview={{
                entityId: row.id,
                entityType: target.kind === "services" ? "service" : "task",
                organizationId,
                projectId,
              }}
            >
              {target.kind === "services" ? (
                <EntityIcon entityType="service" size={24} aria-hidden />
              ) : (
                <EntityIcon
                  entityType="task"
                  workItemIcon={{
                    typeKey: target.typeKey,
                    definition: target.definition,
                  }}
                  size={24}
                  aria-hidden
                />
              )}
              <ListItemText
                primary={row.name}
                slotProps={{ primary: { variant: "body2", noWrap: true } }}
              />
              <Box sx={{ flexShrink: 0 }} data-testid="search-browse-status">
                <EntityNodeStatusChip
                  status={row.status}
                  workItem={
                    target.kind === "work-item"
                      ? { definition: target.definition }
                      : undefined
                  }
                />
              </Box>
            </QuickAccessLinkRow>
          ))}
        </QuickAccessList>
      </Box>
      <QuickAccessPageLink
        page={target.label}
        href={
          target.kind === "services"
            ? `/projects/${projectId}/services`
            : getWorkItemSectionPath(target.typeKey, projectId)
        }
        onNavigated={onNavigated}
      />
    </Box>
  );
};

interface SearchBrowseTabProps {
  organizationId: string;
  projectId: string;
  target: SearchBrowseTarget;
  onNavigated: () => void;
}

export const SearchBrowseTab: React.FC<SearchBrowseTabProps> = ({
  organizationId,
  projectId,
  target,
  onNavigated,
}) => {
  const navigate = useNavigate();
  const isFeatures =
    target.kind === "work-item" &&
    target.typeKey === WORK_ITEM_TYPE_KEYS.Feature;

  if (!isFeatures) {
    return (
      <BrowseList
        key={target.label}
        organizationId={organizationId}
        projectId={projectId}
        target={target}
        onNavigated={onNavigated}
      />
    );
  }

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
      data-testid="search-browse-features"
    >
      <FeaturePicker
        inline
        organizationId={organizationId}
        projectId={projectId}
        label="Search features"
        value={null}
        sx={{ flex: 1, minHeight: 0 }}
        getFeatureHref={(featureId) =>
          WebPathService.feature({ projectId, featureId })
        }
        hoverPreview
        onChange={(featureId, feature) => {
          if (!featureId || !feature) {
            return;
          }
          navigate(WebPathService.feature({ projectId, featureId }));
          onNavigated();
        }}
      />
      <QuickAccessPageLink
        page={target.label}
        href={getWorkItemSectionPath(target.typeKey, projectId)}
        onNavigated={onNavigated}
      />
    </Box>
  );
};
