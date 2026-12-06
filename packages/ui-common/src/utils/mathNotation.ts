/**
 * Pattern sources for math in the word-level diff views, which work on raw text.
 * They mirror the Markdown renderer's rules, including the dollar-amount guard.
 * Group 1 is the formula.
 */

/** `$$formula$$` */
export const DISPLAY_MATH_SOURCE = "\\$\\$(?!\\$)([\\s\\S]+?)\\$\\$";

/** `$formula$` */
export const INLINE_MATH_SOURCE =
  "(?<![\\\\$])\\$(?![\\s$])((?:\\\\.|[^\\\\$`\\n])+?)(?<!\\s)\\$(?![\\d$])";
