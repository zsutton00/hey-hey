import { Box } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import katex from "katex";
import "katex/dist/katex.min.css";
import React, { useMemo } from "react";
import type { MathFormulaProps } from "./MathCode";

/** Loaded lazily: this module is the only place that pulls in KaTeX. */
const MathFormula: React.FC<MathFormulaProps> = ({ source, displayMode }) => {
  const theme = useTheme();
  const errorColor = theme.palette.error.main;

  const html = useMemo(
    () =>
      katex.renderToString(source, {
        displayMode,
        throwOnError: false,
        errorColor,
      }),
    [source, displayMode, errorColor],
  );

  // Formulas keep the surrounding text colour. KaTeX positions its own glyphs,
  // so prose wrapping rules must not break them apart, and a wide display
  // formula scrolls inside its container.
  // KaTeX escapes its input, and `trust` stays off.
  return (
    <Box
      component="span"
      sx={{
        "& .katex": { overflowWrap: "normal", wordBreak: "normal" },
        "& .katex-display": {
          maxWidth: "100%",
          overflowX: "auto",
          overflowY: "hidden",
        },
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

export default MathFormula;
