import { Typography } from "@mui/material";
import type { FeatureRequirementTestsNotWanted } from "../../api";

/** "Ana, 19/12/2026"; undefined while the choice is only proposed. */
const describeRecorded = ({
  recordedAt,
  recordedBy,
}: FeatureRequirementTestsNotWanted): string | undefined => {
  if (!recordedAt || !recordedBy) {
    return undefined;
  }

  return `${recordedBy}, ${new Date(recordedAt).toLocaleDateString()}`;
};

/** A person's choice that a requirement doesn't want Tests, with who, when and why. */
export function RequirementTestsNotWanted({
  choice,
}: {
  choice: FeatureRequirementTestsNotWanted;
}) {
  const recorded = describeRecorded(choice);

  return (
    <Typography
      variant="caption"
      color="text.secondary"
      component="div"
      data-testid="requirement-tests-not-wanted"
      sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
    >
      Tests not wanted
      {recorded ? ` · ${recorded}` : ""}
      {choice.reason ? ` · ${choice.reason}` : ""}
    </Typography>
  );
}
