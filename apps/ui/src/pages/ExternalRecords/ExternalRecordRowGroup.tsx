import type { ExternalRecordDto } from "@hey-hey/contracts/api";
import React from "react";
import { ExternalRecordRow } from "./ExternalRecordRow";

interface ExternalRecordRowGroupProps {
  projectId: string;
  records: ExternalRecordDto[];
}

/**
 * One loaded page's list rows. Memoized so that appending a page, or any other
 * list render, leaves the rows of unchanged pages alone.
 */
export const ExternalRecordRowGroup = React.memo(
  function ExternalRecordRowGroup({
    projectId,
    records,
  }: ExternalRecordRowGroupProps) {
    return (
      <>
        {records.map((record) => (
          <ExternalRecordRow
            key={record.id}
            projectId={projectId}
            record={record}
          />
        ))}
      </>
    );
  },
);
