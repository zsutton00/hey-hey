import { Button, Stack, Typography } from "@mui/material";

export interface SelectionAction {
  label: string;
  onClick?: () => void;
}

export function SelectionBar({
  count,
  actions,
  onClear,
}: {
  count: number;
  actions: readonly SelectionAction[];
  onClear: () => void;
}) {
  if (count === 0) {
    return null;
  }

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
      <Typography
        variant="body2"
        sx={{ fontWeight: 600, mx: 0.5 }}
        aria-live="polite"
      >
        {count} selected
      </Typography>
      {actions.map(({ label, onClick }) => (
        <Button
          key={label}
          size="small"
          disabled={!onClick}
          onClick={onClick}
          data-testid="selection-action"
        >
          {label}
        </Button>
      ))}
      <Button size="small" onClick={onClear} data-testid="selection-clear">
        Clear
      </Button>
    </Stack>
  );
}
