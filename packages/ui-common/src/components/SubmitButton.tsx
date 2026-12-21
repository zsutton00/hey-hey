import SendOutlinedIcon from "@mui/icons-material/SendOutlined";
import {
  Button,
  CircularProgress,
  IconButton,
  type IconButtonProps,
  type SxProps,
  type Theme,
  alpha,
  keyframes,
  useTheme,
} from "@mui/material";
import {
  BRANDED_FOCUS_SX,
  BRANDED_TEAL,
  useBrandedAppearance,
} from "./BrandedFrame";

type ArrayElement<T> = T extends ReadonlyArray<infer Element> ? Element : never;
type SubmitButtonSxArrayElement = ArrayElement<SxProps<Theme>>;
type SubmitButtonSxArray = ReadonlyArray<SubmitButtonSxArrayElement>;

const sharedSubmitButtonSx: SubmitButtonSxArrayElement = {
  minHeight: 40,
  backgroundColor: "primary.main",
  color: "primary.contrastText",
  "&:hover": {
    backgroundColor: "primary.dark",
  },
  "&.Mui-disabled": {
    backgroundColor: "action.disabledBackground",
    color: "action.disabled",
  },
};

// On the dark branded frame the primary action is a white fill with teal text.
const brandedSubmitButtonSx: SubmitButtonSxArrayElement = {
  backgroundColor: "#fff",
  color: BRANDED_TEAL,
  "&:hover": {
    backgroundColor: "rgba(255, 255, 255, 0.9)",
  },
};

const iconOnlySubmitButtonSx: SubmitButtonSxArrayElement = {
  width: 40,
  height: 40,
  minWidth: 40,
  borderRadius: "50%",
};

const labelledSubmitButtonSx: SubmitButtonSxArrayElement = {
  minWidth: 0,
  px: 2,
  borderRadius: 1,
};

// A pending change waiting to be applied: the solid amber fill brightens and
// dims while a soft glow spreads outward and fades. Reduced motion keeps the
// amber fill and drops the animation.
const attentionSx = (theme: Theme): SubmitButtonSxArrayElement => {
  const { main, dark, contrastText } = theme.palette.warning;
  const pulse = keyframes`
    0% {
      background-color: ${dark};
      box-shadow: 0 0 0 0 ${alpha(main, 0.6)};
    }
    50% {
      background-color: ${main};
      box-shadow: 0 0 14px 6px ${alpha(main, 0)};
    }
    100% {
      background-color: ${dark};
      box-shadow: 0 0 0 0 ${alpha(main, 0)};
    }
  `;

  return {
    backgroundColor: main,
    color: contrastText,
    "&:hover": {
      backgroundColor: dark,
    },
    animation: `${pulse} 1.8s ease-in-out infinite`,
    "@media (prefers-reduced-motion: reduce)": {
      animation: "none",
    },
  };
};

const isSxArray = (sx: SxProps<Theme>): sx is SubmitButtonSxArray =>
  Array.isArray(sx);

const normalizeSx = (sx: SxProps<Theme> | undefined): SubmitButtonSxArray => {
  if (!sx) {
    return [];
  }

  return isSxArray(sx) ? sx : [sx];
};

export interface SubmitButtonProps extends IconButtonProps {
  /** Disables the button and shows a spinner while the action runs. */
  loading?: boolean;
  /** Pulses amber to say a change is waiting for this button. Ignored while disabled or loading. */
  attention?: boolean;
  "data-testid"?: string;
}

/** The shared primary action button: submit, send or apply. */
export const SubmitButton = ({
  children,
  loading = false,
  attention = false,
  disabled = false,
  sx,
  "aria-label": ariaLabel,
  "data-testid": testId = "run-stream-external-reply-submit",
  ...iconButtonProps
}: SubmitButtonProps) => {
  const isBranded = useBrandedAppearance();
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  const brandedSx = isBranded
    ? [BRANDED_FOCUS_SX, ...(isDark ? [brandedSubmitButtonSx] : [])]
    : [];
  const isDisabled = disabled || loading;
  const stateSx = attention && !isDisabled ? [attentionSx(theme)] : [];
  const hasLabel = children !== undefined && children !== null;
  const content = loading ? (
    <CircularProgress size={16} color="inherit" />
  ) : (
    (children ?? <SendOutlinedIcon fontSize="small" />)
  );
  const commonProps = {
    ...iconButtonProps,
    // A labelled button is named by its label; only the icon needs one.
    "aria-label": ariaLabel ?? (hasLabel ? undefined : "Send"),
    disabled: isDisabled,
    color: "primary" as const,
    size: "small" as const,
    "data-testid": testId,
    "data-attention": stateSx.length > 0 ? "true" : "false",
  };

  if (hasLabel) {
    return (
      <Button
        {...commonProps}
        sx={[
          sharedSubmitButtonSx,
          labelledSubmitButtonSx,
          ...brandedSx,
          ...stateSx,
          ...normalizeSx(sx),
        ]}
      >
        {content}
      </Button>
    );
  }

  return (
    <IconButton
      {...commonProps}
      sx={[
        sharedSubmitButtonSx,
        iconOnlySubmitButtonSx,
        ...brandedSx,
        ...stateSx,
        ...normalizeSx(sx),
      ]}
    >
      {content}
    </IconButton>
  );
};
