import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import {
  Box,
  ButtonBase,
  DialogTitle,
  IconButton,
  Stack,
  Typography,
} from "@mui/material";
import { useTranslation } from "react-i18next";
import { FunctionalDialog } from "../../Modals/FunctionalDialog";

export interface PlayableMedia {
  mediaId: string;
  fileName: string;
  isVideo: boolean;
  src: string;
}

const stageMediaSx = {
  display: "block",
  width: "100%",
  height: "60vh",
  objectFit: "contain",
} as const;

const stageButtonSx = {
  color: "common.white",
  bgcolor: "grey.800",
  "&:hover": { bgcolor: "grey.700" },
  "&.Mui-disabled": { color: "grey.600", bgcolor: "grey.900" },
} as const;

/** Shows any of a Test run's media large, over the report it came from. */
export function TestRunMediaPlayer({
  files,
  openMediaId,
  onOpenMedia,
  onUnreadable,
  onClose,
}: {
  /** The media that can be shown, in the report's order. */
  files: readonly PlayableMedia[];
  openMediaId: string | null;
  onOpenMedia: (mediaId: string) => void;
  onUnreadable: (mediaId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const index = files.findIndex(({ mediaId }) => mediaId === openMediaId);
  const file = files[index];
  if (!file) {
    return null;
  }

  const previous = files[index - 1];
  const next = files[index + 1];
  const hasSeveral = files.length > 1;

  return (
    <FunctionalDialog
      open
      fullWidth
      maxWidth="lg"
      onClose={onClose}
      workTitle={file.fileName}
      data-testid="test-run-media-player"
    >
      <DialogTitle component="div">
        <Typography
          component="h2"
          variant="subtitle1"
          data-modal-title
          sx={{ overflowWrap: "anywhere" }}
        >
          {file.fileName}
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="test-run-media-position"
        >
          {t("testRun.mediaPosition", {
            kind: t(
              file.isVideo ? "testRun.mediaVideo" : "testRun.mediaScreenshot",
            ),
            position: index + 1,
            total: files.length,
          })}
        </Typography>
      </DialogTitle>

      <Stack
        direction="row"
        alignItems="center"
        spacing={1}
        sx={{ p: 2, bgcolor: "grey.900" }}
      >
        {hasSeveral && (
          <IconButton
            aria-label={t("testRun.mediaPrevious")}
            data-testid="test-run-media-previous"
            disabled={!previous}
            onClick={() => previous && onOpenMedia(previous.mediaId)}
            sx={stageButtonSx}
          >
            <ChevronLeftIcon />
          </IconButton>
        )}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          {file.isVideo ? (
            <Box
              key={file.mediaId}
              component="video"
              controls
              crossOrigin="anonymous"
              src={file.src}
              aria-label={file.fileName}
              data-testid="test-run-media-stage-video"
              onError={() => onUnreadable(file.mediaId)}
              sx={stageMediaSx}
            />
          ) : (
            <Box
              key={file.mediaId}
              component="img"
              crossOrigin="anonymous"
              src={file.src}
              alt={file.fileName}
              data-testid="test-run-media-stage-image"
              onError={() => onUnreadable(file.mediaId)}
              sx={stageMediaSx}
            />
          )}
        </Box>
        {hasSeveral && (
          <IconButton
            aria-label={t("testRun.mediaNext")}
            data-testid="test-run-media-next"
            disabled={!next}
            onClick={() => next && onOpenMedia(next.mediaId)}
            sx={stageButtonSx}
          >
            <ChevronRightIcon />
          </IconButton>
        )}
      </Stack>

      {hasSeveral && (
        <Stack
          component="nav"
          aria-label={t("testRun.media")}
          direction="row"
          spacing={1.5}
          data-testid="test-run-media-strip"
          sx={{ p: 2, overflowX: "auto", flexShrink: 0 }}
        >
          {files.map((candidate) => {
            const isOpen = candidate.mediaId === file.mediaId;
            return (
              <ButtonBase
                key={candidate.mediaId}
                aria-current={isOpen}
                data-testid="test-run-media-strip-item"
                onClick={() => onOpenMedia(candidate.mediaId)}
                sx={{
                  display: "block",
                  flexShrink: 0,
                  width: 150,
                  p: 0.75,
                  textAlign: "left",
                  border: 2,
                  borderColor: isOpen ? "primary.main" : "divider",
                  borderRadius: 1,
                }}
              >
                {candidate.isVideo ? (
                  <Box
                    sx={{
                      height: 66,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "common.white",
                      bgcolor: "grey.900",
                    }}
                  >
                    <PlayArrowIcon />
                  </Box>
                ) : (
                  <Box
                    component="img"
                    crossOrigin="anonymous"
                    src={candidate.src}
                    alt=""
                    sx={{
                      display: "block",
                      width: "100%",
                      height: 66,
                      objectFit: "contain",
                    }}
                  />
                )}
                <Typography variant="caption" noWrap component="div">
                  {candidate.fileName}
                </Typography>
              </ButtonBase>
            );
          })}
        </Stack>
      )}
    </FunctionalDialog>
  );
}
