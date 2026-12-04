import { Box, Stack, Tooltip } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import type {
  DesignArtifactSource,
  DesignCoverage,
} from "../../data/hooks/useDesignCoverage";

// Full-strength palette colours with black text, in both modes. Pale `light`
// shades read as muted on the cards.
const chipSx = (present: boolean) => (theme: Theme) => {
  const palette = present ? theme.palette.success : theme.palette.warning;
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 0.5,
    px: 1,
    py: 0.25,
    border: "1px solid",
    borderColor: palette.main,
    borderRadius: 99,
    bgcolor: palette.main,
    color: theme.palette.common.black,
    typography: "caption",
    fontWeight: 600,
  };
};

const chipExplanation = (label: string, source: DesignArtifactSource) => {
  const artifact = label.toLowerCase();
  if (!source) {
    return `No ${artifact} found yet for this item or its feature.`;
  }
  return source.on === "item"
    ? `This item already has a ${artifact}.`
    : `The ${source.featureName} feature already has a ${artifact}.`;
};

const CoverageChip = ({
  label,
  source,
  testId,
}: {
  label: string;
  source: DesignArtifactSource;
  testId: string;
}) => (
  <Tooltip
    title={chipExplanation(label, source)}
    describeChild
    arrow
    // MUI's default tooltip is see-through grey; use a solid fill.
    slotProps={{
      tooltip: { sx: { bgcolor: "common.black", color: "common.white" } },
      arrow: { sx: { color: "common.black" } },
    }}
  >
    <Box
      component="span"
      data-testid={testId}
      data-present={source !== null}
      sx={chipSx(source !== null)}
    >
      <span aria-hidden="true">{source ? "✓" : "?"}</span>
      {label}
    </Box>
  </Tooltip>
);

export const DesignCoverageSummary = ({
  coverage,
}: {
  coverage: DesignCoverage;
}) => (
  <Stack
    direction="row"
    spacing={0.75}
    useFlexGap
    flexWrap="wrap"
    data-testid="coding-design-coverage"
  >
    <CoverageChip
      label="Diagram"
      source={coverage.diagram}
      testId="coding-design-coverage-diagram"
    />
    <CoverageChip
      label="Mockup"
      source={coverage.mockup}
      testId="coding-design-coverage-mockup"
    />
  </Stack>
);
