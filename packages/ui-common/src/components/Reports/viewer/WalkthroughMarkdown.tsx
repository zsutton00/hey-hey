import React from "react";
import { MarkdownRenderer } from "../../shared/MarkdownRenderer";

/** Prose of a change walkthrough. `muted` sets it behind the prose around it. */
export const WalkthroughMarkdown: React.FC<{
  text: string;
  muted?: boolean;
}> = ({ text, muted = false }) => (
  <MarkdownRenderer
    mentionMode="minimal"
    sx={{
      fontSize: "0.875rem",
      color: muted ? "text.secondary" : "text.primary",
    }}
  >
    {text}
  </MarkdownRenderer>
);
