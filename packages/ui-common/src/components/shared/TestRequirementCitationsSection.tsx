import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import React, { useMemo, useState } from "react";
import {
  EntityType,
  type TestCheckedItem,
  type TestItemCitation,
  type TestRequirementCitation,
} from "../../api";
import { useDiagramElementOwners } from "../../data/hooks/useDiagramElementOwners";
import { useEntityNames } from "../../data/hooks/useEntityNames";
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
  checkedItemKey,
  isItemCitation,
  isRequirementCitation,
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
  /**
   * Keys (`checkedItemKey`) of the entries that changed since the Test was
   * written. When provided, every entry is marked Changed or Unchanged.
   */
  changedKeys?: ReadonlySet<string>;
  /** Entries (by `checkedItemKey`) to mark as added or removed in a review. */
  diffMarks?: ReadonlyMap<string, CheckedItemDiffMark>;
}

export type CheckedItemDiffMark = "added" | "removed";

const DiffChip: React.FC<{ mark: CheckedItemDiffMark | undefined }> = ({
  mark,
}) =>
  mark ? (
    <Chip
      size="small"
      color={mark === "added" ? "success" : "error"}
      label={mark === "added" ? "Added" : "Removed"}
      data-testid="test-checked-item-diff"
      data-diff={mark}
    />
  ) : null;

const ChangeChip: React.FC<{
  changedKeys: ReadonlySet<string> | undefined;
  entry: TestCheckedItem;
}> = ({ changedKeys, entry }) => {
  if (!changedKeys) {
    return null;
  }

  const changed = changedKeys.has(checkedItemKey(entry));
  return (
    <Chip
      size="small"
      color={changed ? "warning" : "success"}
      label={changed ? "Changed" : "Unchanged"}
      data-testid="test-checked-item-change"
      data-changed={changed}
    />
  );
};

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

const sameEntry = (a: TestCheckedItem, b: TestCheckedItem) =>
  checkedItemKey(a) === checkedItemKey(b);

const ITEM_PART_TEXT: Record<TestItemCitation["part"], string> = {
  CONTENT: "Its content",
  DESCRIPTION: "Its description",
};

/**
 * Lists what a Test checks. A requirement links to the Feature that owns it
 * and shows the requirement's current statement, so the wording lives only on
 * the Feature. Any other item (the content of a Mockup, a Diagram or one Diagram
 * element, or a Feature's description) links to the item, and an element also to
 * its Diagram. The snapshot Hey Hey stores in each entry is
 * never shown, and edits write it back untouched.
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
  changedKeys,
  diffMarks,
}) => {
  const parsed = useMemo(
    () => readTestRequirementCitations(content),
    [content],
  );
  const entries = parsed.status === "valid" ? parsed.citations : [];
  const citations = entries.filter(isRequirementCitation);
  const itemEntries = entries.filter(isItemCitation);
  const itemLookups = useMemo(
    () =>
      itemEntries.map((entry) => ({
        entityId: entry.itemId,
        entityType: EntityType.Task,
      })),
    [itemEntries],
  );
  const { names: itemNames, error: itemNamesError } = useEntityNames({
    organizationId,
    entities: itemLookups,
  });
  const itemIds = useMemo(
    () => itemEntries.map((entry) => entry.itemId),
    [itemEntries],
  );
  const elementOwners = useDiagramElementOwners(
    organizationId,
    projectId,
    itemIds,
  );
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
  const { entries: featureEntries, retry } = useFeatureDocumentContent(
    organizationId,
    projectId,
    featureIds,
  );

  if (parsed.status === "invalid") {
    return (
      <Alert severity="warning" data-testid="test-requirements-unavailable">
        What this Test checks could not be read.
      </Alert>
    );
  }

  const featureOf = (featureId: string) => featureEntries.get(featureId)?.data;
  // Saved citations show the last read wording, so a failed refresh keeps it.
  const requirementsOf = (featureId: string) =>
    cachedRequirements(featureEntries.get(featureId));

  const commit = (next: TestCheckedItem[]) =>
    onChange?.(serializeTestRequirementCitations(next));
  const remove = (entry: TestCheckedItem) =>
    commit(entries.filter((candidate) => !sameEntry(candidate, entry)));

  const pickedRead: RequirementsRead | null = pickedFeatureId
    ? readRequirements(featureEntries.get(pickedFeatureId))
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
    candidate !== null && !entries.some((entry) => sameEntry(entry, candidate));

  return (
    <Stack spacing={1.5} data-testid="test-requirement-citations">
      {entries.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          Nothing listed yet.
        </Typography>
      ) : (
        citations.map((citation) => {
          const feature = featureOf(citation.featureId);
          const requirement = requirementsOf(citation.featureId).find(
            (record) => record.id === citation.requirementId,
          );

          const problem = citationProblem(
            featureEntries.get(citation.featureId),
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
              <ChangeChip changedKeys={changedKeys} entry={citation} />
              <DiffChip mark={diffMarks?.get(checkedItemKey(citation))} />
              {onChange ? (
                <IconButton
                  size="small"
                  aria-label="Remove citation"
                  disabled={disabled}
                  onClick={() => remove(citation)}
                >
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              ) : null}
            </Box>
          );
        })
      )}

      {itemEntries.map((entry) => {
        const name = itemNames.get(`${EntityType.Task}:${entry.itemId}`);
        const diagram = elementOwners.get(entry.itemId);
        return (
          <Box
            key={checkedItemKey(entry)}
            data-testid="test-checked-item"
            data-part={entry.part}
            sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}
          >
            <Box sx={{ flex: 1, minWidth: 0 }}>
              {name ? (
                <MarkdownRenderer
                  mentionConfig={mentionConfig}
                >{`@[task:${entry.itemId}|${name}]`}</MarkdownRenderer>
              ) : (
                <Typography
                  variant="body2"
                  color="text.secondary"
                  data-testid="test-checked-item-state"
                  data-state={itemNamesError ? "read-failed" : "loading"}
                >
                  {itemNamesError
                    ? "This item could not be read."
                    : "Loading item…"}
                </Typography>
              )}
              {diagram ? (
                <Box data-testid="test-checked-item-diagram">
                  <MarkdownRenderer
                    mentionConfig={mentionConfig}
                  >{`Diagram element in @[task:${diagram.id}|${diagram.name}]`}</MarkdownRenderer>
                </Box>
              ) : (
                <Typography variant="body2">
                  {ITEM_PART_TEXT[entry.part]}
                </Typography>
              )}
            </Box>
            <ChangeChip changedKeys={changedKeys} entry={entry} />
            <DiffChip mark={diffMarks?.get(checkedItemKey(entry))} />
            {onChange ? (
              <IconButton
                size="small"
                aria-label="Remove checked item"
                disabled={disabled}
                onClick={() => remove(entry)}
              >
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            ) : null}
          </Box>
        );
      })}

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
                commit([...entries, candidate]);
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
