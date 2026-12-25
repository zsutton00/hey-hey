import { Stack, Typography } from "@mui/material";
import React from "react";
import type { TestCheckedItem } from "../../api";
import {
  checkedItemKey,
  diffCheckedItems,
  readTestRequirementCitations,
  serializeTestRequirementCitations,
} from "../../utils/testItem";
import type { MarkdownRendererMentionConfig } from "./MarkdownRenderer";
import {
  TestRequirementCitationsSection,
  type CheckedItemDiffMark,
} from "./TestRequirementCitationsSection";

const marksFor = (
  entries: readonly TestCheckedItem[] | undefined,
  mark: CheckedItemDiffMark,
): Array<[string, CheckedItemDiffMark]> =>
  (entries ?? []).map((entry) => [checkedItemKey(entry), mark]);

/** What a Test checks before and after a change, marking what was removed and added. */
export const TestRequirementCitationsComparison: React.FC<{
  before: unknown;
  after: unknown;
  labels: { before: string; after: string };
  mentionConfig: MarkdownRendererMentionConfig;
}> = ({ before, after, labels, mentionConfig }) => {
  const diff = diffCheckedItems(before, after);
  const versions = [
    {
      label: labels.before,
      content: before,
      marks: new Map(marksFor(diff?.removed, "removed")),
    },
    {
      label: labels.after,
      content: after,
      marks: new Map(marksFor(diff?.added, "added")),
    },
  ];

  return (
    <Stack
      direction={{ xs: "column", md: "row" }}
      spacing={2}
      data-testid="test-requirement-citations-comparison"
    >
      {versions.map(({ label, content, marks }, index) => (
        <Stack
          key={index}
          spacing={1}
          sx={{ flex: 1, minWidth: 0 }}
          data-testid="test-requirement-citations-version"
        >
          <Typography variant="caption">{label}</Typography>
          <TestRequirementCitationsSection
            content={content}
            organizationId={mentionConfig.organizationId}
            projectId={mentionConfig.projectId}
            mentionConfig={mentionConfig}
            diffMarks={marks}
          />
        </Stack>
      ))}
    </Stack>
  );
};

/**
 * One version of what a Test checks, read against the original: its entries,
 * then those it dropped, each marked. For layouts that lay out versions themselves.
 */
export const TestRequirementCitationsBranch: React.FC<{
  original: unknown;
  content: unknown;
  mentionConfig: MarkdownRendererMentionConfig;
}> = ({ original, content, mentionConfig }) => {
  const diff = diffCheckedItems(original, content);
  const state = readTestRequirementCitations(content);
  const withRemoved =
    diff && state.status === "valid"
      ? serializeTestRequirementCitations([...state.citations, ...diff.removed])
      : content;

  return (
    <TestRequirementCitationsSection
      content={withRemoved}
      organizationId={mentionConfig.organizationId}
      projectId={mentionConfig.projectId}
      mentionConfig={mentionConfig}
      diffMarks={
        new Map([
          ...marksFor(diff?.added, "added"),
          ...marksFor(diff?.removed, "removed"),
        ])
      }
    />
  );
};
