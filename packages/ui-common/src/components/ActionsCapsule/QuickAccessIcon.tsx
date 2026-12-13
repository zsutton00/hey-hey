import { createSvgIcon } from "@mui/material";

/** Solid light amber, matching the theme's warning hue. */
const AMBER_BACKGROUND = "#FFE0B2";

/** A speed-dial gauge: an open ring with tick marks over an amber disc. */
export const QuickAccessIcon = createSvgIcon(
  <g fill="none">
    <circle cx="12" cy="13.4" r="8.82" fill={AMBER_BACKGROUND} />
    <path
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      d="M12 22.22a8.82 8.82 0 1 0-8.82-8.82M16.74 1.79H7.26m8.28 7.86l-4.13 4.13m-4.66 3.2H1.54m7.52 3.15h-5.2"
    />
  </g>,
  "QuickAccess",
);
