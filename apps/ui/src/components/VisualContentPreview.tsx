import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  CircularProgress,
} from "@mui/material";
import { WorkItemReadView } from "@hey-hey/ui-common/components";
import { WorkflowGraphSurface } from "@hey-hey/ui-common/components/shared/WorkflowMentionInlineRenderer";
import type { ContentPreviewRequest } from "@hey-hey/ui-common/context";
import {
  useDiagramElementReferences,
  useWorkItem,
  useWorkItemGraph,
  useWorkItemTypeByKey,
} from "@hey-hey/ui-common/data";
import {
  getTaskSectionContent,
  selectInlineWorkItemSections,
  selectWorkItemSections,
} from "@hey-hey/ui-common/utils";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { selectGraphWorkItemRoute } from "../utils/graphWorkItemRouting";
import { buildWorkflowGraphDataFromAggregate } from "../utils/workflowStepEdges";
import { WORK_ITEM_TYPE_KEYS } from "../types/workItemTypes";

export function VisualContentPreview({
  request,
  organizationId,
  projectId,
}: {
  request: ContentPreviewRequest;
  organizationId: string;
  projectId: string;
}) {
  const { t } = useTranslation();
  const { visual, entityId } = request;
  const elementId = visual === "diagram_element" ? entityId : undefined;
  const isMockup = visual === "mockup";
  const [sectionKey, setSectionKey] = useState<string>();
  const itemQuery = useWorkItem(
    organizationId,
    "task",
    isMockup ? entityId : "",
    {
      projectId,
      enabled: isMockup,
    },
  );
  const { workItem } = itemQuery;
  const graphQuery = useWorkItemGraph(
    organizationId,
    projectId,
    visual === "diagram" ? entityId : undefined,
    { incidentRelationshipTypes: ["GUARANTEES", "IMPLEMENTS", "CONSUMES"] },
  );
  const elementQuery = useDiagramElementReferences(
    organizationId,
    projectId,
    elementId ? [elementId] : [],
  );
  const graph = elementId ? elementQuery.references[0]?.graph : graphQuery.data;
  const typeKey = isMockup ? workItem?.type : WORK_ITEM_TYPE_KEYS.Diagram;
  const typeQuery = useWorkItemTypeByKey(organizationId, projectId, typeKey);
  const definition = typeQuery.error
    ? undefined
    : typeQuery.workItemTypeDefinition;
  const graphRoute = selectGraphWorkItemRoute({
    typeKey,
    definition,
    isFetched: typeQuery.isFetched,
  });
  const graphData = useMemo(
    () => buildWorkflowGraphDataFromAggregate(graph, definition),
    [graph, definition],
  );
  const selection = selectInlineWorkItemSections(
    selectWorkItemSections({
      typeKey,
      definition,
      isFetched: typeQuery.isFetched,
    }),
  );
  const visualSections =
    selection.status === "resolved"
      ? selection.sections.filter((section) =>
          getTaskSectionContent(workItem?.sections, section.key).trim(),
        )
      : [];
  const selectedSection =
    visualSections.find(({ key }) => key === sectionKey) ?? visualSections[0];
  const loading = isMockup
    ? (!itemQuery.isFetched && !itemQuery.error) ||
      (Boolean(workItem) && !typeQuery.isFetched && !typeQuery.error)
    : (elementId
        ? elementQuery.isLoading
        : !graphQuery.isFetched && !graphQuery.error) ||
      (Boolean(graph) && !typeQuery.isFetched && !typeQuery.error);

  let unavailable: string | undefined;
  if (!loading) {
    const root = isMockup ? workItem : graph?.root;
    const error = isMockup ? itemQuery.error : graphQuery.error;
    if (error && !root) {
      unavailable = `read failed (${error.name}: ${error.message})`;
    } else if (!root) {
      unavailable = elementId
        ? "element reference did not resolve"
        : "item was not found";
    } else if (root.status === "ARCHIVED" || root.archivedAt) {
      unavailable = "item is archived";
    } else if (selection.status === "unavailable") {
      unavailable = `registry definition unavailable (${selection.reason}${typeQuery.error ? `: ${typeQuery.error.message}` : ""})`;
    } else if (
      isMockup ? !selectedSection : !graphData || graphRoute.status !== "graph"
    ) {
      unavailable = isMockup
        ? "no materialized visual section"
        : `no supported Diagram graph (${graphRoute.status})`;
    }
  }

  useEffect(() => {
    if (unavailable) {
      console.warn(
        `Visual Preview for ${visual} ${entityId} unavailable: ${unavailable}`,
      );
    }
  }, [entityId, unavailable, visual]);

  if (loading) {
    return (
      <CircularProgress
        aria-label={t("common.loading", "Loading")}
        sx={{ m: "auto" }}
      />
    );
  }

  if (unavailable) {
    return (
      <Alert severity="info" data-testid="visual-preview-unavailable">
        {t("preview.visualUnavailable", "This visual is unavailable.")}
      </Alert>
    );
  }

  if (!isMockup && graphData) {
    return (
      <Box
        data-testid="visual-preview-diagram"
        sx={{ width: "100%", flex: 1, minWidth: 0, minHeight: 0 }}
      >
        <WorkflowGraphSurface
          graphData={graphData}
          highlightedStepId={elementId}
          sizing="container"
        />
      </Box>
    );
  }

  if (selection.status !== "resolved" || !selectedSection) {
    return null;
  }

  return (
    <Box
      data-testid="visual-preview-mockup"
      sx={{ width: "100%", minWidth: 0 }}
    >
      {visualSections.length > 1 && (
        <ButtonGroup
          size="small"
          aria-label={t("preview.visualSection", "Visual section")}
          sx={{ m: 1 }}
        >
          {visualSections.map((section) => (
            <Button
              key={section.key}
              aria-pressed={section.key === selectedSection.key}
              variant={
                section.key === selectedSection.key ? "contained" : "outlined"
              }
              onClick={() => setSectionKey(section.key)}
            >
              {section.label}
            </Button>
          ))}
        </ButtonGroup>
      )}
      <WorkItemReadView
        sections={workItem?.sections}
        sectionSelection={{ ...selection, sections: [selectedSection] }}
        htmlCssRenderingContext="page"
        mentionConfig={{ organizationId, projectId }}
        visualOnly
      />
    </Box>
  );
}
