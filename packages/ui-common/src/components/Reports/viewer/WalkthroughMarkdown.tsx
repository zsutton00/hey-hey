import React from "react";
import { MarkdownRenderer } from "../../shared/MarkdownRenderer";

/**
 * Prose of a change walkthrough. `muted` sets it behind the prose around it;
 * `lead` sets it larger, for the text that opens a step.
 */
export const WalkthroughMarkdown: React.FC<{
  text: string;
  muted?: boolean;
  lead?: boolean;
}> = ({ text, muted = false, lead = false }) => (
  <MarkdownRenderer
    mentionMode="minimal"
    sx={{
      fontSize: lead ? "1.08rem" : "0.875rem",
      color: muted ? "text.secondary" : "text.primary",
    }}
  >
    {text}
  </MarkdownRenderer>
);
