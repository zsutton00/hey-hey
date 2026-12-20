import type { ReactNode } from "react";
import { Button, Checkbox, Stack, Typography } from "@mui/material";

export interface SelectionAction {
  label: string;
  onClick?: () => void;
  startIcon?: ReactNode;
}

export function SelectionBar({
  selectedCount,
  selectableCount,
  onToggleAll,
  actions,
}: {
  selectedCount: number;
  selectableCount: number;
  onToggleAll: () => void;
  actions: readonly SelectionAction[];
}) {
  const allSelected = selectableCount > 0 && selectedCount === selectableCount;
  const partlySelected = selectedCount > 0 && !allSelected;

  return (
    <Stack
      role="group"
      aria-label="Selection actions"
      direction="row"
      useFlexGap
      flexWrap="wrap"
      gap={0.5}
      alignItems="center"
      sx={{
        p: 1,
        bgcolor: "background.default",
        borderRadius: 1,
        border: 1,
        borderColor: "divider",
      }}
      data-testid="selection-bar"
    >
      <Checkbox
        size="small"
        checked={allSelected}
        indeterminate={partlySelected}
        disabled={selectableCount === 0}
        onChange={onToggleAll}
        slotProps={{
          input: {
            "aria-label": "Select all",
            // MUI's `indeterminate` only swaps the icon; set the native mixed state too.
            ref: (input: HTMLInputElement | null) => {
              if (input) {
                input.indeterminate = partlySelected;
              }
            },
          },
        }}
        data-testid="selection-select-all"
      />
      <Typography
        variant="body2"
        sx={{ fontWeight: 600, mx: 0.5 }}
        aria-live="polite"
        data-testid="selection-count"
      >
        {selectedCount > 0
          ? `${selectedCount} of ${selectableCount} selected`
          : "Select all"}
      </Typography>
      {actions.map(({ label, onClick, startIcon }) => (
        <Button
          key={label}
          size="small"
          startIcon={startIcon}
          disabled={!onClick}
          onClick={onClick}
          data-testid="selection-action"
        >
          {label}
        </Button>
      ))}
    </Stack>
  );
}
