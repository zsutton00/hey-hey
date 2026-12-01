import React from "react";
import { MarkdownRenderer } from "../../shared/MarkdownRenderer";

/** Keeps a following control on the line the last paragraph ends on. */
const INLINE_ENDING_SX = {
  display: "inline",
  "& > p:last-child": { display: "inline" },
} as const;

/**
 * Prose Review wrote: Markdown with entity mentions, sized by its surroundings.
 * Report frames preserve whitespace, which would add gaps between blocks.
 */
export const ReviewProse: React.FC<{
  text: string;
  /** A control placed directly after the last line. */
  trailing?: React.ReactNode;
}> = ({ text, trailing }) => {
  const prose = (
    <MarkdownRenderer
      allowMentionEscapes
      mentionMode="minimal"
      sx={{
        fontSize: "inherit",
        whiteSpace: "normal",
        ...(trailing ? INLINE_ENDING_SX : {}),
      }}
    >
      {text}
    </MarkdownRenderer>
  );

  if (!trailing) {
    return prose;
  }

  return (
    <div>
      {prose}
      {trailing}
    </div>
  );
};
