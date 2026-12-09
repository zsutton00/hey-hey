import React, { Suspense } from "react";
import type { Components } from "react-markdown";
import { logger } from "../../../utils/logger";

export interface MathFormulaProps {
  source: string;
  displayMode: boolean;
}

const MathSource: React.FC<MathFormulaProps> = ({ source, displayMode }) => {
  const delimiter = displayMode ? "$$" : "$";
  return <>{`${delimiter}${source}${delimiter}`}</>;
};

const LazyMathFormula = React.lazy(() =>
  import("./MathFormula").catch((error: unknown) => {
    logger.error("ui", "Math typesetting failed to load; showing source", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { default: MathSource };
  }),
);

/** A typeset formula that shows its source until KaTeX has loaded. */
export const Formula: React.FC<MathFormulaProps> = (formula) => (
  <Suspense fallback={<MathSource {...formula} />}>
    <LazyMathFormula {...formula} />
  </Suspense>
);

type CodeComponent = NonNullable<Components["code"]>;
type CodeProps = React.ComponentProps<
  Exclude<CodeComponent, keyof React.JSX.IntrinsicElements>
>;

/**
 * Typeset the `code` elements that math parsing produced and hand every other
 * one to the surface's own `code` component.
 */
export const createMathAwareCode = (
  codeComponent: CodeComponent,
): CodeComponent => {
  const MathAwareCode = (props: CodeProps) => {
    const classNames = props.className?.split(" ") ?? [];
    const displayMode = classNames.includes("math-display");

    if (!displayMode && !classNames.includes("math-inline")) {
      if (typeof codeComponent === "string") {
        const { node: _node, ...intrinsicProps } = props;
        return React.createElement(codeComponent, intrinsicProps);
      }
      return React.createElement(codeComponent, props);
    }

    return (
      <Formula source={String(props.children)} displayMode={displayMode} />
    );
  };

  return MathAwareCode;
};
