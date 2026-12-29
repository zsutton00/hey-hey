import {
  FormControlLabel,
  Radio,
  type FormControlLabelProps,
  type Theme,
} from "@mui/material";

/** The filled row a "Choose one" option sits on. */
export const conversationCardChoiceSurfaceSx = (theme: Theme) => ({
  bgcolor: theme.palette.action.hover,
  borderRadius: 1,
  px: 1.5,
  py: 1.5,
  "&:hover": { bgcolor: theme.palette.action.selected },
});

export type ConversationCardChoiceOptionProps = Omit<
  FormControlLabelProps,
  "control" | "sx"
> & {
  /** Lines the radio up with the first line of a label that has several. */
  alignTop: boolean;
};

/** One option of a "Choose one" radio group on a conversation card. */
export const ConversationCardChoiceOption = ({
  alignTop,
  ...option
}: ConversationCardChoiceOptionProps) => (
  <FormControlLabel
    {...option}
    control={<Radio />}
    sx={(theme) => ({
      ...conversationCardChoiceSurfaceSx(theme),
      alignItems: alignTop ? "flex-start" : "center",
      m: 0,
      width: "100%",
      "& .MuiFormControlLabel-label": { flex: 1 },
    })}
  />
);
