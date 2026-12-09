import { createSvgIcon } from "@mui/material";

/** A lightning bolt in a rounded square, in the style of a slash-command key. */
export const QuickAccessIcon = createSvgIcon(
  <g
    fill="none"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="1.5"
  >
    <path d="M21 3.6v16.8a.6.6 0 0 1-.6.6H3.6a.6.6 0 0 1-.6-.6V3.6a.6.6 0 0 1 .6-.6h16.8a.6.6 0 0 1 .6.6" />
    <path d="M13.2 6.5 8.5 13H12l-1.2 4.5 4.7-6.5H12z" />
  </g>,
  "QuickAccess",
);
