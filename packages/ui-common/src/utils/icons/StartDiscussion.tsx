import { SvgIcon } from "@mui/material";
import type { SvgIconProps } from "@mui/material";

/** Round chat bubble with an arrow: carry this into a new discussion. */
export const StartDiscussionIcon = (props: SvgIconProps) => (
  <SvgIcon {...props} viewBox="0 0 12 12">
    <path
      fill="currentColor"
      d="M6 1C3.24 1 1 3.24 1 6c0 .87.22 1.69.61 2.4l-.59 1.95c-.05.18 0 .37.12.5c.13.13.32.18.5.12l1.95-.59A5.002 5.002 0 0 0 11 6c0-2.76-2.24-5-5-5m0 9c-.77 0-1.48-.21-2.09-.59a.53.53 0 0 0-.41-.05l-1.26.38l.38-1.26c.04-.14.02-.28-.05-.41c-.37-.61-.58-1.32-.58-2.08c0-2.21 1.79-4 4-4s4 1.79 4 4s-1.79 4-4 4z"
    />
    <path
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1"
      d="M3.9 6h4.2M6.4 4.3 8.1 6 6.4 7.7"
    />
  </SvgIcon>
);
