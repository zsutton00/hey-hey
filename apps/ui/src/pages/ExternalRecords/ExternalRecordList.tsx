import type { ExternalRecordDto } from "@hey-hey/contracts/api";
import { Stack } from "@mui/material";
import React from "react";
import { ExternalRecordRowGroup } from "./ExternalRecordRowGroup";

interface ExternalRecordListProps {
  projectId: string;
  recordPages: ExternalRecordDto[][];
}

interface FocusedRow {
  element: Element;
  recordId: string;
}

/**
 * The loaded records, drawn one page at a time. A refresh can move a record to
 * another page, which replaces its row, so a focused link is focused again in
 * the new row. A class, because only `getSnapshotBeforeUpdate` reads focus
 * before the old row is removed.
 */
export class ExternalRecordList extends React.Component<ExternalRecordListProps> {
  private readonly listRef = React.createRef<HTMLUListElement>();

  getSnapshotBeforeUpdate(): FocusedRow | null {
    const element = document.activeElement;
    if (!element || !this.listRef.current?.contains(element)) {
      return null;
    }
    const row = element.closest("[data-external-record-id]");
    const recordId = row?.getAttribute("data-external-record-id");
    return recordId ? { element, recordId } : null;
  }

  componentDidUpdate(
    _props: ExternalRecordListProps,
    _state: unknown,
    focused: FocusedRow | null,
  ) {
    // A link still in the document kept its row, and any focus change is
    // someone else's.
    if (
      !focused ||
      focused.element.isConnected ||
      document.activeElement !== document.body
    ) {
      return;
    }
    this.listRef.current
      ?.querySelector<HTMLAnchorElement>(
        `[data-external-record-id="${focused.recordId}"] a`,
      )
      ?.focus({ preventScroll: true });
  }

  render() {
    const { projectId, recordPages } = this.props;
    return (
      <Stack
        component="ul"
        ref={this.listRef}
        sx={{ listStyle: "none", m: 0, p: 0 }}
      >
        {recordPages.map((pageRecords, pageIndex) => (
          // Pages are only appended or re-read in place.
          <ExternalRecordRowGroup
            key={pageIndex}
            projectId={projectId}
            records={pageRecords}
          />
        ))}
      </Stack>
    );
  }
}
