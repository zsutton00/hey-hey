import { createContext, useContext } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Box, ButtonBase, keyframes, styled } from "@mui/material";

export const BRANDED_PAGE_BACKGROUND = "#333";
export const BRANDED_TEAL = "#3fa7b5";
export const BRANDED_RULE_COLOR = "rgb(255 255 255 / 22%)";
/** Translucent fills: a card, then the lighter step used for cards nested inside one. */
export const BRANDED_CARD_FILL = "rgb(255 255 255 / 8%)";
export const BRANDED_NESTED_FILL = "rgb(255 255 255 / 5%)";
export const BRANDED_NESTED_HEADER_FILL = "rgb(255 255 255 / 6%)";
export const BRANDED_NESTED_RULE_COLOR = "rgb(255 255 255 / 16%)";

const PAGE_BACKGROUND = BRANDED_PAGE_BACKGROUND;
const LIGHT_BRANDED_TEAL = "#2f7f8c";
const RULE_COLOR = BRANDED_RULE_COLOR;

const fadeIn = keyframes`
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
`;

/**
 * Fades content in when it first shows, so moving between screens is not a hard
 * cut. Put it on the content, not on a dark page background, which must not flash.
 * A screen can set `--branded-fade-ms` on an ancestor to change the length.
 */
export const BRANDED_FADE_IN_SX = {
  animation: `${fadeIn} var(--branded-fade-ms, 400ms) cubic-bezier(0.4, 0, 0.2, 1) both`,
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
} as const;

const BrandedAppearanceContext = createContext(false);

/**
 * Marks a subtree as sitting on the branded `#333` frame. Shared conversation
 * pieces read it to switch from the app's default look to the translucent one,
 * so other conversation surfaces are untouched.
 */
export const BrandedAppearanceProvider = BrandedAppearanceContext.Provider;

export const useBrandedAppearance = (): boolean =>
  useContext(BrandedAppearanceContext);

/** Uppercase teal title inside a branded card. */
export const BrandedCardTitle = styled("h2")({
  margin: "0 0 1rem",
  color: BRANDED_TEAL,
  fontSize: "0.85rem",
  fontWeight: 700,
  letterSpacing: "0.1em",
  textTransform: "uppercase",
});

/**
 * The standalone frame screen: dark page, centred content that fades in. Give each
 * screen of a multi-screen flow its own `key` so the next screen fades in too.
 * Fonts come from apps/ui/index.html.
 */
export const BrandedPage = styled("main", {
  shouldForwardProp: (prop) =>
    prop !== "appearance" && prop !== "as" && prop !== "sx" && prop !== "theme",
})<{ appearance?: "fixed-dark" | "theme" }>(({ appearance, theme }) => ({
  "& > *": BRANDED_FADE_IN_SX,
  boxSizing: "border-box",
  minHeight: "100vh",
  padding: "clamp(2rem, 6vw, 5rem) 1.5rem",
  background: PAGE_BACKGROUND,
  color: "#fff",
  fontFamily: '"Atkinson Hyperlegible", Arial, sans-serif',
  lineHeight: 1.5,
  textAlign: "center",
  // Scope the palette to this frame, including pieces nested inside its content.
  "--branded-wordmark": BRANDED_TEAL,
  "--branded-line": "rgb(255 255 255 / 72%)",
  "--branded-card-rule": RULE_COLOR,
  "--branded-card-fill": BRANDED_CARD_FILL,
  ...(appearance === "theme" && {
    background: theme.palette.background.default,
    color: theme.palette.text.primary,
    "--branded-wordmark":
      theme.palette.mode === "light" ? LIGHT_BRANDED_TEAL : BRANDED_TEAL,
    "--branded-line": theme.palette.text.secondary,
    "--branded-card-rule": theme.palette.divider,
    "--branded-card-fill": theme.palette.action.hover,
  }),
}));

export const BrandedWordmark = styled("p")({
  margin: "0 0 1.5rem",
  color: `var(--branded-wordmark, ${BRANDED_TEAL})`,
  fontFamily: 'Monoton, "Arial Black", Arial, sans-serif',
  fontSize: "2.2rem",
  fontWeight: 400,
  letterSpacing: "0.05em",
});

const HeadlineText = styled("h1")({
  margin: "0 auto",
  fontFamily: '"Work Sans", "Arial Black", Arial, sans-serif',
  fontSize: "clamp(1.8rem, 4.6vw, 2.9rem)",
  fontWeight: 900,
  lineHeight: 1.05,
  textTransform: "uppercase",
});

const HeadlineLine = styled("p")({
  maxWidth: "32rem",
  margin: "0.75rem auto 0",
  color: "var(--branded-line, rgb(255 255 255 / 72%))",
});

export interface BrandedHeadlineProps {
  children: ReactNode;
  /** Optional line beneath the headline, outside any card. */
  line?: ReactNode;
}

export function BrandedHeadline({
  children,
  line,
}: BrandedHeadlineProps): React.JSX.Element {
  return (
    <Box sx={{ mb: "2rem" }}>
      <HeadlineText>{children}</HeadlineText>
      {line ? <HeadlineLine>{line}</HeadlineLine> : null}
    </Box>
  );
}

/** Translucent card; `padding` and `maxWidth` override the defaults through `sx`. */
export const BrandedCard = styled("section")({
  boxSizing: "border-box",
  maxWidth: "440px",
  margin: "0 auto",
  padding: "1.5rem",
  border: "1px solid",
  borderColor: `var(--branded-card-rule, ${RULE_COLOR})`,
  borderRadius: "10px",
  backgroundColor: `var(--branded-card-fill, ${BRANDED_CARD_FILL})`,
  textAlign: "left",
});

/** Question card nested in a branded card: one look for text and choice questions. */
export const BRANDED_QUESTION_CARD_SX = {
  border: `1px solid ${BRANDED_NESTED_RULE_COLOR}`,
  borderRadius: "10px",
  bgcolor: BRANDED_NESTED_FILL,
  backgroundImage: "none",
  mb: 2,
} as const;

export interface BrandedQuestionHeaderProps {
  title: ReactNode;
  required?: boolean;
  trailing?: ReactNode;
}

/** Teal "Q", the question title and its required marker, with no strip or divider. */
export function BrandedQuestionHeader({
  title,
  required = false,
  trailing,
}: BrandedQuestionHeaderProps) {
  return (
    <Box
      data-testid="branded-question-header"
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1.5,
        px: 2,
        pt: 1.5,
        pb: 0.5,
      }}
    >
      <Box
        component="span"
        aria-hidden
        sx={{
          fontSize: "1.5rem",
          fontWeight: 700,
          color: BRANDED_TEAL,
          flexShrink: 0,
        }}
      >
        Q
      </Box>
      <Box
        component="span"
        sx={{ flex: 1, fontSize: "0.875rem", color: "#fff" }}
      >
        {title}
        {required && (
          <Box component="span" sx={{ ml: 0.5, color: BRANDED_TEAL }}>
            *
          </Box>
        )}
      </Box>
      {trailing}
    </Box>
  );
}

/** Text input look shared by every branded form; pair with `BRANDED_FIELD_LABEL_SX` above it. */
export const BRANDED_FIELD_SX = {
  mb: 2,
  "& .MuiInputBase-root": {
    color: "#fff",
    background: "rgb(255 255 255 / 5%)",
  },
  "& .MuiOutlinedInput-notchedOutline": {
    borderColor: "rgb(255 255 255 / 35%)",
  },
  "& .MuiInputBase-root:hover .MuiOutlinedInput-notchedOutline": {
    borderColor: "rgb(255 255 255 / 70%)",
  },
} as const;

export const BRANDED_FIELD_LABEL_SX = {
  color: "#fff",
  fontWeight: 700,
  fontSize: "0.85rem",
} as const;

/** Teal underlined text link, for secondary navigation inside a branded card. */
export const BRANDED_LINK_SX = {
  color: BRANDED_TEAL,
  fontSize: "0.85rem",
  textTransform: "uppercase",
  textDecoration: "underline",
} as const;

export type BrandedButtonVariant = "primary" | "secondary";

interface BrandedButtonOwnProps {
  variant?: BrandedButtonVariant;
}

const StyledBrandedButton = styled(ButtonBase, {
  shouldForwardProp: (prop) => prop !== "brandedVariant",
})<{ brandedVariant: BrandedButtonVariant }>(({ brandedVariant }) => ({
  // One size definition for both variants keeps them identical in height and width.
  boxSizing: "border-box",
  display: "flex",
  width: "100%",
  minHeight: "2.8rem",
  padding: "0.65rem 1.4rem",
  borderRadius: "4px",
  font: "inherit",
  fontWeight: 600,
  textDecoration: "none",
  border:
    brandedVariant === "secondary"
      ? "1px solid rgb(255 255 255 / 70%)"
      : "1px solid transparent",
  background: brandedVariant === "primary" ? "#fff" : "transparent",
  color: brandedVariant === "primary" ? PAGE_BACKGROUND : "#fff",
  "&.Mui-disabled": { opacity: 0.6, cursor: "not-allowed" },
}));

export function BrandedButton({
  variant = "primary",
  ...props
}: BrandedButtonOwnProps &
  Omit<ComponentProps<typeof ButtonBase>, "variant">): React.JSX.Element {
  return <StyledBrandedButton brandedVariant={variant} {...props} />;
}

const DividerRoot = styled("div")({
  display: "flex",
  alignItems: "center",
  gap: "0.75rem",
  margin: "1rem 0",
  color: "rgb(255 255 255 / 72%)",
  fontSize: "0.85rem",
  "&::before, &::after": {
    content: '""',
    flex: 1,
    borderTop: `1px solid ${RULE_COLOR}`,
  },
});

export function BrandedDivider({
  label,
}: {
  label: string;
}): React.JSX.Element {
  return (
    <DividerRoot role="separator" aria-label={label.toLowerCase()}>
      {label}
    </DividerRoot>
  );
}
