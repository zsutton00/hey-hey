import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import { Box, Button } from "@mui/material";
import { useTranslation } from "react-i18next";

interface NewMessagesButtonProps {
  onClick: () => void;
}

/** Pinned to the bottom of the visible conversation, taking up no space in it. */
export const NewMessagesButton = ({ onClick }: NewMessagesButtonProps) => {
  const { t } = useTranslation();

  return (
    <Box
      sx={{
        position: "sticky",
        bottom: 16,
        height: 0,
        zIndex: 1,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        pointerEvents: "none",
      }}
    >
      <Button
        variant="contained"
        size="small"
        startIcon={<ArrowDownwardIcon />}
        onClick={onClick}
        data-testid="new-messages-button"
        sx={{ borderRadius: 999, flexShrink: 0, pointerEvents: "auto" }}
      >
        {t("conversation.newMessages")}
      </Button>
    </Box>
  );
};
