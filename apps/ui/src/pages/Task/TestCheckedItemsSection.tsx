import AddIcon from "@mui/icons-material/Add";
import { Box, Button, Typography } from "@mui/material";
import { TestRequirementCitationsSection } from "@hey-hey/ui-common/components";
import { checkedItemKey } from "@hey-hey/ui-common/utils";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useLeafTestRunContext } from "./LeafTestRunContext";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface TestCheckedItemsSectionProps {
  organizationId: string;
  projectId: string;
  content: string;
  /** Opens the page's edit mode, where items to check are added. */
  onAddItem: () => void;
}

/**
 * What a leaf Test checks, each item marked Changed or Unchanged since the Test
 * was written, with a way to add another.
 */
export function TestCheckedItemsSection({
  organizationId,
  projectId,
  content,
  onAddItem,
}: TestCheckedItemsSectionProps) {
  const { changeContent } = useProjectAccess();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const run = useLeafTestRunContext();
  const changedItems = run?.freshness?.changedItems;
  const changedKeys = useMemo(
    () =>
      changedItems
        ? new Set(changedItems.map(({ item }) => checkedItemKey(item)))
        : undefined,
    [changedItems],
  );

  return (
    <Box data-testid="work-item-section" data-section-key="requirements">
      <Typography variant="subtitle1" fontWeight={600}>
        {t("testPage.checksTitle")}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {t("testPage.checksHint")}
      </Typography>
      <TestRequirementCitationsSection
        content={content}
        organizationId={organizationId}
        projectId={projectId}
        mentionConfig={{ organizationId, projectId, navigate }}
        changedKeys={changedKeys}
      />
      {changeContent && (
        <Button
          size="small"
          startIcon={<AddIcon />}
          sx={{ mt: 1 }}
          onClick={onAddItem}
          data-testid="test-add-checked-item"
        >
          {t("testPage.addCheck")}
        </Button>
      )}
    </Box>
  );
}
