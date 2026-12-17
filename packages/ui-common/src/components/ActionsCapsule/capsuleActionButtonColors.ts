export const buttonColors = [
  "rgb(20,98,113)",
  "rgb(43,129,142)",
  "rgb(63,146,158)",
  "rgb(76,187,194)",
  "rgb(82,157,164)",
] as const;

/** Bold amber; too light for a white icon, so it carries a dark one. */
export const quickAccessColor = "#F59E0B" as const;

export const discussColor = "rgb(124, 58, 237)" as const;

export const screenButtonColors = {
  light: { background: "#5b3fa0", foreground: "#fff" },
  dark: { background: "#5b3fa0", foreground: "#fff" },
} as const;

/** Purple shades for screen buttons, cycled by position like the round buttons' teal ones. All carry a white icon. */
export const screenButtonShades = [
  "#5b3fa0",
  "#4a2f8a",
  "#6c4fb5",
  "#533896",
  "#7a5bc2",
] as const;
