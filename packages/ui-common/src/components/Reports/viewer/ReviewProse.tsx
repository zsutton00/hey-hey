import React from "react";
import { MarkdownRenderer } from "../../shared/MarkdownRenderer";

/**
 * Prose Review wrote: Markdown with entity mentions, sized by its surroundings.
 * Report frames preserve whitespace, which would add gaps between blocks.
 */
export const ReviewProse: React.FC<{ text: string }> = ({ text }) => (
  <MarkdownRenderer
    allowMentionEscapes
    mentionMode="minimal"
    sx={{ fontSize: "inherit", whiteSpace: "normal" }}
  >
    {text}
  </MarkdownRenderer>
);
