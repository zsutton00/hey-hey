import { Box } from "@mui/material";
import { useCallback, useState } from "react";
import { SuiteRunsPage } from "./SuiteRunsPage";

interface SuiteRunsTabProps {
  organizationId: string;
  projectId: string;
  suiteId: string;
}

/**
 * The Test monitor runs started from this suite, newest first, a page at a
 * time. Every run of a suite is a monitor run, and a monitor sits under the
 * item it started from.
 */
export function SuiteRunsTab({
  organizationId,
  projectId,
  suiteId,
}: SuiteRunsTabProps) {
  const [pageCount, setPageCount] = useState(1);
  const handleLoadOlder = useCallback(() => {
    setPageCount((count) => count + 1);
  }, []);
  const pages = Array.from({ length: pageCount }, (_, index) => index + 1);

  return (
    <Box sx={{ p: 3 }} data-testid="suite-runs-tab">
      <Box
        sx={{ display: "flex", flexDirection: "column", gap: 1 }}
        data-testid="suite-runs-list"
      >
        {pages.map((page) => (
          <SuiteRunsPage
            key={page}
            organizationId={organizationId}
            projectId={projectId}
            suiteId={suiteId}
            page={page}
            isLastPage={page === pageCount}
            onLoadOlder={handleLoadOlder}
          />
        ))}
      </Box>
    </Box>
  );
}
