import type { Components } from "react-markdown";
import EditIcon from "@mui/icons-material/Edit";
import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import React from "react";
import { Link as RouterLink } from "react-router-dom";
import type {
  MaterializedWorkItemSection,
  WorkItemTypeSectionDefinition,
} from "../../api";
import { usePathService } from "../../contexts";
import { buildEntityHref } from "../../utils/buildEntityHref";
import {
  MarkdownRenderer,
  type MarkdownRendererMentionConfig,
} from "./MarkdownRenderer";
import { useReadViewMarkdownComponents } from "./readViewMarkdownComponents";
import {
  getTaskSectionContent,
  type WorkItemSectionSelection,
} from "../../utils/workItemSections";
import {
  readFeatureRequirementsSection,
  isCanonicalFeatureRequirementsDefinition,
} from "../../utils/featureRequirementsSection";

import {
  REQUIREMENTS_EMPTY_STATE_TEXT,
  REQUIREMENTS_HELPER_TEXT,
} from "../../constants/workItemCopy";
import { StructuredRequirementsView } from "./StructuredRequirementsView";
import { ImageSectionRenderer } from "./ImageSectionRenderer";
import { isImageSectionDefinition } from "./imageSection";
import { HtmlCssSectionRenderer } from "./HtmlCssSectionRenderer";
import { StructuredMockupSectionRenderer } from "./StructuredMockupSectionRenderer";
import {
  EVAL_CASE_INPUTS_SCHEMA_REF,
  EvalCaseInputsSection,
} from "./EvalCaseInputsSection";
import { TestRequirementCitationsSection } from "./TestRequirementCitationsSection";
import { TEST_REQUIREMENT_CITATIONS_SCHEMA_REF } from "../../utils/testItem";
import { JsonSectionRenderer } from "./JsonSectionRenderer";
import { ModeFilesSectionRenderer } from "./ModeFilesSectionRenderer";
import { isModeFilesSection, isModeSettingsSection } from "./modeFilesSection";
import { ModeSettingsSectionRenderer } from "./ModeSettingsSectionRenderer";

export interface WorkItemReadViewProps {
  sections: readonly MaterializedWorkItemSection[] | undefined;
  sectionSelection?: WorkItemSectionSelection;
  mentionConfig?: MarkdownRendererMentionConfig;
  onEdit?: () => void;
  requirementsPreview?: WorkItemRequirementsPreview;
  htmlCssRenderingContext?: "inline" | "page";
  visualSectionTitle?: string;
  visualOnly?: boolean;
  visualSectionEntity?: WorkItemVisualSectionEntity;
  visualSectionActions?: React.ReactNode;
  /**
   * Lets a page render a section its own way. Returning undefined keeps the
   * default rendering; returning null shows nothing for that section.
   */
  renderSection?: (
    section: WorkItemTypeSectionDefinition,
    value: string,
  ) => React.ReactNode | undefined;
  /**
   * Shown directly after the visual (Mockup) sections. When given, the visual
   * sections come first and the remaining sections follow this content.
   */
  afterVisualSections?: React.ReactNode;
}

export interface WorkItemRequirementsPreview {
  limit: number;
  resetKey: string;
}

export interface WorkItemVisualSectionEntity {
  entityType: "task";
  entityId: string;
  projectId: string;
  organizationId?: string;
}

const renderTextSection = (
  key: string,
  label: string,
  value?: string | null,
  emptyLabel = "Not provided",
  markdownComponents?: Components,
  mentionConfig?: MarkdownRendererMentionConfig,
) => {
  return (
    <Box data-testid="work-item-section" data-section-key={key}>
      <Typography variant="subtitle1" fontWeight={600} gutterBottom>
        {label}
      </Typography>
      {value ? (
        <Typography
          variant="body1"
          component="div"
          sx={{
            color: "text.primary",
            wordBreak: "break-word",
            whiteSpace: "normal",
          }}
        >
          <MarkdownRenderer
            components={markdownComponents}
            mentionConfig={mentionConfig}
          >
            {value}
          </MarkdownRenderer>
        </Typography>
      ) : (
        <Typography variant="body2" color="text.secondary" fontStyle="italic">
          {emptyLabel}
        </Typography>
      )}
    </Box>
  );
};

export const WorkItemReadView: React.FC<WorkItemReadViewProps> = ({
  sections,
  sectionSelection,
  mentionConfig,
  onEdit,
  requirementsPreview,
  htmlCssRenderingContext = "inline",
  visualSectionTitle,
  visualOnly = false,
  visualSectionEntity,
  visualSectionActions,
  renderSection,
  afterVisualSections,
}) => {
  const markdownComponents = useReadViewMarkdownComponents();
  const pathService = usePathService();

  const resolvedSections =
    sectionSelection?.status === "resolved" ? sectionSelection.sections : [];
  const isVisualSection = (section: WorkItemTypeSectionDefinition): boolean =>
    section.kind === "html/css" || section.kind === "structured-mockup";
  // A page that attaches content to the visual sections shows them first.
  const declaredSections = afterVisualSections
    ? [
        ...resolvedSections.filter(isVisualSection),
        ...resolvedSections.filter((section) => !isVisualSection(section)),
      ]
    : resolvedSections;
  const visualSectionCount = declaredSections.filter(
    (section) =>
      section.kind === "html/css" || section.kind === "structured-mockup",
  ).length;
  const lastVisualSectionIndex = declaredSections.reduce(
    (last, section, index) => (isVisualSection(section) ? index : last),
    -1,
  );
  const getVisualSectionLabel = (sectionLabel: string): string => {
    if (!visualSectionTitle) return sectionLabel;
    return visualSectionCount === 1
      ? visualSectionTitle
      : `${visualSectionTitle} — ${sectionLabel}`;
  };
  const visualSectionHref =
    visualSectionEntity?.entityId.trim() && visualSectionEntity.projectId.trim()
      ? buildEntityHref(pathService, visualSectionEntity.projectId, {
          entityType: visualSectionEntity.entityType,
          entityId: visualSectionEntity.entityId,
        })
      : undefined;
  const renderVisualSectionHeader = (sectionLabel: string): React.ReactNode => {
    const title = visualSectionTitle ?? sectionLabel;
    const titleLink = visualSectionTitle ? (
      <Typography
        variant="subtitle1"
        fontWeight={600}
        component={visualSectionHref ? RouterLink : "span"}
        to={visualSectionHref}
        data-testid={
          visualSectionHref ? "work-item-visual-section-title-link" : undefined
        }
        sx={
          visualSectionHref
            ? {
                color: "primary.main",
                textDecoration: "none",
                "&:hover": { textDecoration: "underline" },
                "&:focus-visible": {
                  outline: (theme) => `2px solid ${theme.palette.primary.main}`,
                  outlineOffset: 2,
                },
              }
            : undefined
        }
      >
        {title}
      </Typography>
    ) : (
      <Typography variant="subtitle1" fontWeight={600} component="span">
        {title}
      </Typography>
    );
    const sectionSuffix =
      visualSectionTitle && visualSectionCount > 1 ? ` — ${sectionLabel}` : "";
    return visualSectionActions ? (
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        flexWrap="wrap"
        sx={{ mb: 0.35 }}
      >
        {titleLink}
        {sectionSuffix ? (
          <Typography component="span" variant="subtitle1" fontWeight={600}>
            {sectionSuffix}
          </Typography>
        ) : null}
        {visualSectionActions}
      </Stack>
    ) : sectionSuffix ? (
      <Stack direction="row" sx={{ mb: 0.35 }}>
        {titleLink}
        <Typography component="span" variant="subtitle1" fontWeight={600}>
          {sectionSuffix}
        </Typography>
      </Stack>
    ) : (
      titleLink
    );
  };

  return (
    <Box sx={{ position: "relative" }}>
      {onEdit && (
        <Button
          startIcon={<EditIcon />}
          onClick={onEdit}
          variant="outlined"
          size="small"
          sx={{
            position: "absolute",
            top: -20,
            right: 0,
          }}
        >
          Edit
        </Button>
      )}
      <Stack spacing={3}>
        {declaredSections.map((section, sectionIndex) => {
          const value = getTaskSectionContent(sections, section.key);
          const materializedSection = sections?.find(
            (candidate) => candidate.key === section.key,
          );
          const sectionProposalId =
            materializedSection &&
            "materializedProposalId" in materializedSection
              ? String(materializedSection.materializedProposalId)
              : undefined;
          const visualSectionLabel = getVisualSectionLabel(section.label);
          const customSection = renderSection?.(section, value);
          const trailing =
            sectionIndex === lastVisualSectionIndex
              ? afterVisualSections
              : null;
          if (customSection !== undefined) {
            return (
              <React.Fragment key={section.key}>
                {customSection}
                {trailing}
              </React.Fragment>
            );
          }
          return (
            <React.Fragment key={section.key}>
              {section.kind === "json" &&
              isModeFilesSection({
                typeKey:
                  sectionSelection?.status === "resolved"
                    ? sectionSelection.typeKey
                    : undefined,
                key: section.key,
                kind: section.kind,
              }) ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                    {section.label}
                  </Typography>
                  <ModeFilesSectionRenderer
                    content={value}
                    mentionConfig={mentionConfig}
                  />
                </Box>
              ) : section.kind === "json" &&
                isModeSettingsSection({
                  typeKey:
                    sectionSelection?.status === "resolved"
                      ? sectionSelection.typeKey
                      : undefined,
                  key: section.key,
                  kind: section.kind,
                }) ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                    {section.label}
                  </Typography>
                  <ModeSettingsSectionRenderer content={value} />
                </Box>
              ) : isImageSectionDefinition(section) ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                    {section.label}
                  </Typography>
                  <ImageSectionRenderer content={value} label={section.label} />
                </Box>
              ) : section.kind === "json" &&
                section.schemaRef === EVAL_CASE_INPUTS_SCHEMA_REF ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                    {section.label}
                  </Typography>
                  <EvalCaseInputsSection
                    content={value}
                    mentionConfig={mentionConfig}
                  />
                </Box>
              ) : section.kind === "json" &&
                section.schemaRef === TEST_REQUIREMENT_CITATIONS_SCHEMA_REF &&
                mentionConfig ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                    {section.label}
                  </Typography>
                  <TestRequirementCitationsSection
                    content={value}
                    organizationId={mentionConfig.organizationId}
                    projectId={mentionConfig.projectId}
                    mentionConfig={mentionConfig}
                  />
                </Box>
              ) : section.kind === "json" &&
                !isCanonicalFeatureRequirementsDefinition(
                  sectionSelection?.status === "resolved"
                    ? sectionSelection.typeKey
                    : undefined,
                  section,
                ) ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                    {section.label}
                  </Typography>
                  <JsonSectionRenderer content={value} />
                </Box>
              ) : section.kind === "html/css" ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  {!visualOnly && renderVisualSectionHeader(section.label)}
                  <HtmlCssSectionRenderer
                    content={value}
                    definition={section}
                    context={htmlCssRenderingContext}
                    preserveCanvasWidth={visualOnly}
                    title={`${visualSectionLabel} mockup`}
                    organizationId={
                      visualSectionEntity?.organizationId ??
                      mentionConfig?.organizationId
                    }
                    mockupSource={
                      visualSectionEntity?.entityId
                        ? {
                            kind: "workItem",
                            workItemId: visualSectionEntity.entityId,
                          }
                        : undefined
                    }
                    projectId={visualSectionEntity?.projectId}
                    materializedProposalId={sectionProposalId}
                  />
                </Box>
              ) : section.kind === "structured-mockup" ? (
                <Box
                  data-testid="work-item-section"
                  data-section-key={section.key}
                >
                  {!visualOnly && renderVisualSectionHeader(section.label)}
                  <StructuredMockupSectionRenderer
                    content={value}
                    definition={section}
                    context={htmlCssRenderingContext}
                    centerCanvas={visualOnly}
                    materializedProposalId={sectionProposalId}
                    organizationId={mentionConfig?.organizationId}
                    projectId={mentionConfig?.projectId}
                  />
                </Box>
              ) : section.key === "requirements" ? (
                renderRequirementsSection(
                  section.label,
                  value,
                  markdownComponents,
                  mentionConfig,
                  sectionSelection?.status === "resolved"
                    ? sectionSelection.typeKey
                    : undefined,
                  materializedSection,
                  requirementsPreview,
                )
              ) : (
                renderTextSection(
                  section.key,
                  section.label,
                  value,
                  "Not provided",
                  markdownComponents,
                  mentionConfig,
                )
              )}
              {trailing}
            </React.Fragment>
          );
        })}
      </Stack>
    </Box>
  );
};

const renderRequirementsSection = (
  label: string,
  value: string | null | undefined,
  markdownComponents: Components,
  mentionConfig?: MarkdownRendererMentionConfig,
  typeKey?: string,
  section?: MaterializedWorkItemSection,
  requirementsPreview?: WorkItemRequirementsPreview,
): React.ReactNode => {
  // Feature requirements are always structured records, so the stored content
  // alone decides the state: empty content is empty, never raw JSON text.
  const canonicalState =
    typeKey === "FEATURE"
      ? readFeatureRequirementsSection(section?.materializedMarkdown)
      : undefined;

  return (
    <RequirementsSectionFrame label={label}>
      {canonicalState?.status === "invalid" ? (
        <Alert severity="error" data-testid="feature-requirements-invalid">
          {canonicalState.reason}
        </Alert>
      ) : canonicalState?.status === "valid" ? (
        <StructuredRequirementsView
          key={requirementsPreview?.resetKey}
          requirements={canonicalState.records}
          previewLimit={requirementsPreview?.limit}
          badgeMentions={requirementsPreview !== undefined}
        />
      ) : canonicalState?.status === "valid-empty" ||
        canonicalState?.status === "absent" ? (
        <Typography variant="body2" color="text.secondary" fontStyle="italic">
          {REQUIREMENTS_EMPTY_STATE_TEXT}
        </Typography>
      ) : value ? (
        <Typography
          variant="body1"
          component="div"
          sx={{
            color: "text.primary",
            wordBreak: "break-word",
            whiteSpace: "normal",
          }}
        >
          <MarkdownRenderer
            components={markdownComponents}
            mentionConfig={mentionConfig}
          >
            {value}
          </MarkdownRenderer>
        </Typography>
      ) : (
        <Typography variant="body2" color="text.secondary" fontStyle="italic">
          {REQUIREMENTS_EMPTY_STATE_TEXT}
        </Typography>
      )}
    </RequirementsSectionFrame>
  );
};

const RequirementsSectionFrame: React.FC<{
  label: string;
  children: React.ReactNode;
}> = ({ label, children }) => (
  <Box
    data-testid="feature-requirements-section"
    data-section-key="requirements"
  >
    <Typography variant="subtitle1" fontWeight={600} gutterBottom>
      {label}
    </Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
      {REQUIREMENTS_HELPER_TEXT}
    </Typography>
    {children}
  </Box>
);
