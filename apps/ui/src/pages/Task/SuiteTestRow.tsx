import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import { Box, Chip, Stack, Typography } from "@mui/material";
import { TestFreshnessIndicator } from "@hey-hey/ui-common/components";
import { WebPathService } from "@hey-hey/ui-common/services";
import type React from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { LeafResultChip } from "./LeafResultChip";
import { SuiteResultChip } from "./SuiteResultChip";

interface SuiteTestRowProps {
  organizationId: string;
  projectId: string;
  test: { id: string; name: string; type: string; isTestSuite?: boolean };
}

const isNavigationModified = (event: React.MouseEvent): boolean =>
  event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0;

/**
 * One of a suite's Tests: its name and latest result, opening its own page. A
 * child suite shows its own derived result and is not expanded here.
 */
export function SuiteTestRow({
  organizationId,
  projectId,
  test,
}: SuiteTestRowProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const href = WebPathService.task({ projectId, taskId: test.id });
  const isSuite = test.isTestSuite === true;

  return (
    <Box component="li" sx={{ borderBottom: 1, borderColor: "divider" }}>
      <Box
        component="a"
        href={href}
        data-testid="suite-test-row"
        data-test-id={test.id}
        data-suite={isSuite}
        onClick={(event: React.MouseEvent) => {
          if (isNavigationModified(event)) {
            return;
          }
          event.preventDefault();
          navigate(href);
        }}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1.5,
          py: 1.5,
          color: "text.primary",
          textDecoration: "none",
        }}
      >
        <Stack
          direction="row"
          gap={1}
          alignItems="center"
          flexWrap="wrap"
          sx={{ flex: 1, minWidth: 0 }}
        >
          {isSuite && (
            <Chip
              size="small"
              variant="outlined"
              label={t("testSuite.suiteTag")}
              data-testid="suite-test-row-suite-tag"
            />
          )}
          <Typography variant="body1">{test.name}</Typography>
          {isSuite ? (
            <SuiteResultChip
              organizationId={organizationId}
              projectId={projectId}
              suite={test}
              showCount
            />
          ) : (
            <>
              <LeafResultChip
                organizationId={organizationId}
                projectId={projectId}
                testId={test.id}
              />
              <TestFreshnessIndicator
                organizationId={organizationId}
                projectId={projectId}
                taskId={test.id}
              />
            </>
          )}
        </Stack>
        <ChevronRightIcon color="action" />
      </Box>
    </Box>
  );
}
