import {
  Alert,
  Box,
  Button,
  IconButton,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import React, { useMemo, useState } from "react";
import type { TestRequirementCitation } from "../../api";
import {
  FeatureUnavailableError,
  type FeatureContentEntry,
} from "../../data/collections/featureDocumentContent";
import { useFeatureDocumentContent } from "../../data/hooks/useFeatureDocumentContent";
import { FeaturePicker } from "../Features/FeaturePicker";
import {
  FEATURE_REQUIREMENTS_SECTION_KEY,
  readFeatureRequirementsSection,
} from "../../utils/featureRequirementsSection";
import {
  readTestRequirementCitations,
  serializeTestRequirementCitations,
} from "../../utils/testItem";
import {
  MarkdownRenderer,
  type MarkdownRendererMentionConfig,
} from "./MarkdownRenderer";

export interface TestRequirementCitationsSectionProps {
  /** The stored section: JSON text or the already decoded object. */
  content: unknown;
  organizationId: string;
  projectId: string;
  /** When provided the citations are editable and receive the new section. */
  onChange?: (content: string) => void;
  disabled?: boolean;
  mentionConfig?: MarkdownRendererMentionConfig;
}

/** Why a saved citation's requirement text cannot be shown right now. */
type CitationProblem =
  | "loading"
  | "read-failed"
  | "refresh-failed"
  | "feature-unavailable"
  | "requirement-removed";

const CITATION_PROBLEM_TEXT: Record<CitationProblem, string> = {
  loading: "Loading requirement…",
  "read-failed": "This requirement could not be read.",
  "refresh-failed":
    "Could not refresh this requirement; showing the wording last read.",
  "feature-unavailable": "This Feature is no longer available.",
  "requirement-removed": "This requirement is no longer on the Feature.",
};

/**
 * What, if anything, is wrong with showing a citation's requirement. A cached
 * statement stays visible through a failed refresh, with the failure beside it.
 */
const citationProblem = (
  entry: FeatureContentEntry | undefined,
  hasStatement: boolean,
): CitationProblem | null => {
  if (entry?.status === "error") {
    if (entry.error instanceof FeatureUnavailableError) {
      return "feature-unavailable";
    }

    return hasStatement ? "refresh-failed" : "read-failed";
  }
  if (hasStatement) {
    return null;
  }

  return entry?.status === "ready" ? "requirement-removed" : "loading";
};

/** The picked Feature's requirements, by what its own read has reported. */
type RequirementsRead =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; records: RequirementRecords };

type RequirementRecords = ReadonlyArray<{ id: string; statement: string }>;

/** The requirements in the Feature's last read content, whatever happened since. */
const cachedRequirements = (
  entry: FeatureContentEntry | undefined,
): RequirementRecords => {
  const section = entry?.data?.sections?.find(
    (candidate) => candidate.key === FEATURE_REQUIREMENTS_SECTION_KEY,
  );
  const state = readFeatureRequirementsSection(section?.materializedMarkdown);

  return state.status === "valid" ? state.records : [];
};

/**
 * What the picker may offer. A failed read is a failure even when older
 * content is cached: the picker only offers requirements it could just read.
 */
const readRequirements = (
  entry: FeatureContentEntry | undefined,
): RequirementsRead => {
  if (entry?.status === "error") {
    return { status: "failed" };
  }

  const section = entry?.data?.sections?.find(
    (candidate) => candidate.key === FEATURE_REQUIREMENTS_SECTION_KEY,
  );
  const state = readFeatureRequirementsSection(section?.materializedMarkdown);
  if (state.status === "valid") {
    return { status: "ready", records: state.records };
  }
  if (entry?.status !== "ready") {
    return { status: "loading" };
  }

  return state.status === "invalid"
    ? { status: "failed" }
    : { status: "ready", records: [] };
};

const sameCitation = (a: TestRequirementCitation, b: TestRequirementCitation) =>
  a.featureId === b.featureId && a.requirementId === b.requirementId;

/**
 * Lists the requirements a Test verifies. Each citation links to the Feature
 * that owns the requirement and shows the requirement's current statement, so
 * the wording lives only on the Feature.
 */
export const TestRequirementCitationsSection: React.FC<
  TestRequirementCitationsSectionProps
> = ({
  content,
  organizationId,
  projectId,
  onChange,
  disabled = false,
  mentionConfig,
}) => {
  const parsed = useMemo(
    () => readTestRequirementCitations(content),
    [content],
  );
  const citations = parsed.status === "valid" ? parsed.citations : [];
  const [pickedFeatureId, setPickedFeatureId] = useState<string | null>(null);
  const [pickedRequirementId, setPickedRequirementId] = useState("");

  const featureIds = useMemo(
    () => [
      ...new Set([
        ...citations.map((citation) => citation.featureId),
        ...(pickedFeatureId ? [pickedFeatureId] : []),
      ]),
    ],
    [citations, pickedFeatureId],
  );
  const { entries, retry } = useFeatureDocumentContent(
    organizationId,
    projectId,
    featureIds,
  );

  if (parsed.status === "invalid") {
    return (
      <Alert severity="warning" data-testid="test-requirements-unavailable">
        The requirements this Test verifies could not be read.
      </Alert>
    );
  }

  const featureOf = (featureId: string) => entries.get(featureId)?.data;
  // Saved citations show the last read wording, so a failed refresh keeps it.
  const requirementsOf = (featureId: string) =>
    cachedRequirements(entries.get(featureId));

  const commit = (next: TestRequirementCitation[]) =>
    onChange?.(serializeTestRequirementCitations(next));

  const pickedRead: RequirementsRead | null = pickedFeatureId
    ? readRequirements(entries.get(pickedFeatureId))
    : null;
  const pickedRequirements =
    pickedRead?.status === "ready" ? pickedRead.records : [];
  // A selection counts only while it is among the requirements now on offer.
  const selectedRequirementId = pickedRequirements.some(
    (record) => record.id === pickedRequirementId,
  )
    ? pickedRequirementId
    : "";
  const candidate: TestRequirementCitation | null =
    pickedFeatureId && selectedRequirementId
      ? { featureId: pickedFeatureId, requirementId: selectedRequirementId }
      : null;
  const canAdd =
    candidate !== null && !citations.some((c) => sameCitation(c, candidate));

  return (
    <Stack spacing={1.5} data-testid="test-requirement-citations">
      {citations.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No requirements cited yet.
        </Typography>
      ) : (
        citations.map((citation) => {
          const feature = featureOf(citation.featureId);
          const requirement = requirementsOf(citation.featureId).find(
            (record) => record.id === citation.requirementId,
          );

          const problem = citationProblem(
            entries.get(citation.featureId),
            requirement !== undefined,
          );

          return (
            <Box
              key={`${citation.featureId}:${citation.requirementId}`}
              data-testid="test-requirement-citation"
              sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <MarkdownRenderer
                  mentionConfig={mentionConfig}
                >{`@[feature:${citation.featureId}|${
                  feature?.name ?? "Feature"
                }]`}</MarkdownRenderer>
                {requirement ? (
                  <Typography variant="body2">
                    {requirement.statement}
                  </Typography>
                ) : null}
                {problem ? (
                  <Stack
                    direction="row"
                    spacing={1}
                    alignItems="center"
                    data-testid="test-requirement-state"
                    data-state={problem}
                  >
                    <Typography variant="body2" color="text.secondary">
                      {CITATION_PROBLEM_TEXT[problem]}
                    </Typography>
                    {problem === "read-failed" ||
                    problem === "refresh-failed" ? (
                      <Button
                        size="small"
                        data-testid="test-requirement-retry"
                        onClick={() => void retry(citation.featureId)}
                      >
                        Retry
                      </Button>
                    ) : null}
                  </Stack>
                ) : null}
              </Box>
              {onChange ? (
                <IconButton
                  size="small"
                  aria-label="Remove citation"
                  disabled={disabled}
                  onClick={() =>
                    commit(citations.filter((c) => !sameCitation(c, citation)))
                  }
                >
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              ) : null}
            </Box>
          );
        })
      )}

      {onChange ? (
        <Stack spacing={1}>
          <FeaturePicker
            organizationId={organizationId}
            projectId={projectId}
            label="Feature"
            size="small"
            fullWidth
            disabled={disabled}
            value={pickedFeatureId}
            onChange={(featureId) => {
              setPickedFeatureId(featureId);
              setPickedRequirementId("");
            }}
          />
          <Select
            size="small"
            displayEmpty
            fullWidth
            disabled={disabled || pickedRequirements.length === 0}
            value={selectedRequirementId}
            onChange={(event) => setPickedRequirementId(event.target.value)}
          >
            <MenuItem value="" disabled>
              Choose a requirement
            </MenuItem>
            {pickedRequirements.map((record) => (
              <MenuItem key={record.id} value={record.id}>
                {record.statement}
              </MenuItem>
            ))}
          </Select>
          {pickedFeatureId && pickedRead && pickedRead.status !== "ready" ? (
            <Stack
              direction="row"
              spacing={1}
              alignItems="center"
              data-testid="test-requirement-picker-state"
              data-state={pickedRead.status}
            >
              <Typography variant="body2" color="text.secondary">
                {pickedRead.status === "loading"
                  ? "Loading requirements…"
                  : "This Feature's requirements could not be read."}
              </Typography>
              {pickedRead.status === "failed" ? (
                <Button
                  size="small"
                  data-testid="test-requirement-picker-retry"
                  onClick={() => void retry(pickedFeatureId)}
                >
                  Retry
                </Button>
              ) : null}
            </Stack>
          ) : null}
          {pickedFeatureId &&
          pickedRead?.status === "ready" &&
          pickedRead.records.length === 0 ? (
            <Typography
              variant="body2"
              color="text.secondary"
              data-testid="test-requirement-picker-state"
              data-state="empty"
            >
              This Feature has no requirements
            </Typography>
          ) : null}
          <Box>
            <Button
              size="small"
              variant="outlined"
              disabled={disabled || !canAdd}
              onClick={() => {
                if (!candidate || !canAdd) {
                  return;
                }
                commit([...citations, candidate]);
                setPickedRequirementId("");
              }}
            >
              Cite requirement
            </Button>
          </Box>
        </Stack>
      ) : null}
    </Stack>
  );
};
