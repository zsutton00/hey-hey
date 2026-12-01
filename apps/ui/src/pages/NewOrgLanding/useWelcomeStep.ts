import { useState } from "react";
import { parseAsStringLiteral, useQueryState } from "nuqs";

const steps = [
  "intro",
  "project-description",
  "followups",
  "features",
  "start",
] as const;

export function useWelcomeStep(hasFinalStep: boolean) {
  const [value, setValue] = useQueryState(
    "welcomeStep",
    parseAsStringLiteral(steps)
      .withDefault("intro")
      .withOptions({ history: "push" }),
  );
  const count = hasFinalStep ? steps.length : steps.length - 1;
  const index = value === "start" && !hasFinalStep ? 0 : steps.indexOf(value);
  const [visitedFinalStep, setVisitedFinalStep] = useState(false);
  const onFinalStep = hasFinalStep && index === count - 1;

  if (onFinalStep && !visitedFinalStep) {
    setVisitedFinalStep(true);
  }

  return {
    index,
    count,
    onFinalStep,
    visitedFinalStep: hasFinalStep && visitedFinalStep,
    goTo: (next: number) => void setValue(steps[next] ?? "intro"),
  };
}
