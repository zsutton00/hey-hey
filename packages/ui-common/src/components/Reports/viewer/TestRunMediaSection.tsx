import {
  Box,
  Button,
  ButtonBase,
  Skeleton,
  Stack,
  Typography,
} from "@mui/material";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TestReportMedia, TestReportMediaFile } from "../../../api";
import {
  localRunMediaUrl,
  resolveLocalDirectoryRuntimeBaseUrl,
} from "../../AgentSession/runtime/directoryBindingApi";
import { useLocalCliForSession } from "../../AgentSession/runtime/hooks/useLocalCliForSession";
import { TestRunMediaPlayer, type PlayableMedia } from "./TestRunMediaPlayer";

const isVideo = ({ mediaType }: TestReportMediaFile): boolean =>
  mediaType.startsWith("video/");

/**
 * The video and screenshots a Test run saved. They live on the computer that
 * ran the Test, so any other device only names them.
 */
export function TestRunMediaSection({ media }: { media: TestReportMedia }) {
  const { t } = useTranslation();
  const localCli = useLocalCliForSession(media.machineId);
  const [unreadableIds, setUnreadableIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [openMediaId, setOpenMediaId] = useState<string | null>(null);
  const sectionRef = useRef<HTMLDivElement>(null);

  if (localCli.status === "checking") {
    return (
      <Skeleton
        variant="rounded"
        height={160}
        data-testid="test-run-media-checking"
      />
    );
  }

  if (localCli.status === "unavailable") {
    return <MediaOnAnotherComputer files={media.files} />;
  }

  const baseUrl = resolveLocalDirectoryRuntimeBaseUrl();
  const playable: PlayableMedia[] = [];
  const missing: TestReportMediaFile[] = [];
  for (const file of media.files) {
    if (file.mediaId === null || unreadableIds.has(file.mediaId)) {
      missing.push(file);
      continue;
    }
    playable.push({
      mediaId: file.mediaId,
      fileName: file.fileName,
      isVideo: isVideo(file),
      src: localRunMediaUrl(
        baseUrl,
        media.runId,
        file.mediaId,
        media.machineId,
      ),
    });
  }
  const videos = playable.filter((file) => file.isVideo);
  const screenshots = playable.filter((file) => !file.isVideo);

  const markUnreadable = (mediaId: string) =>
    setUnreadableIds((current) => new Set(current).add(mediaId));
  const openLarger = (mediaId: string) => {
    sectionRef.current
      ?.querySelectorAll("video")
      .forEach((video) => video.pause());
    setOpenMediaId(mediaId);
  };

  return (
    <Stack
      ref={sectionRef}
      component="section"
      aria-label={t("testRun.media")}
      data-testid="test-run-media"
      spacing={1.5}
    >
      {playable.length > 0 && (
        // Wraps on its own width, so a narrow reply puts screenshots below.
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2 }}>
          {videos.length > 0 && (
            <Stack spacing={1.5} sx={{ flex: "2.4 1 320px", minWidth: 0 }}>
              {videos.map((video) => (
                <Box
                  key={video.mediaId}
                  component="figure"
                  sx={{ m: 0, minWidth: 0 }}
                >
                  <Box
                    component="video"
                    controls
                    crossOrigin="anonymous"
                    preload="metadata"
                    src={video.src}
                    aria-label={video.fileName}
                    data-testid="test-run-media-video"
                    onError={() => markUnreadable(video.mediaId)}
                    sx={{
                      display: "block",
                      width: "100%",
                      maxHeight: 480,
                      bgcolor: "grey.900",
                      borderRadius: 1,
                    }}
                  />
                  <Stack
                    component="figcaption"
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    spacing={1}
                  >
                    <FileName>{video.fileName}</FileName>
                    <Button
                      size="small"
                      data-testid="test-run-media-open-larger"
                      onClick={() => openLarger(video.mediaId)}
                      sx={{ flexShrink: 0 }}
                    >
                      {t("testRun.mediaOpenLarger")}
                    </Button>
                  </Stack>
                </Box>
              ))}
            </Stack>
          )}
          {screenshots.length > 0 && (
            <Box
              sx={{
                flex: "1 1 160px",
                minWidth: 0,
                display: "grid",
                alignContent: "start",
                gap: 1.5,
                gridTemplateColumns:
                  "repeat(auto-fill, minmax(min(160px, 100%), 1fr))",
              }}
            >
              {screenshots.map((screenshot) => (
                <Box
                  key={screenshot.mediaId}
                  component="figure"
                  sx={{ m: 0, minWidth: 0 }}
                >
                  <ButtonBase
                    aria-label={t("testRun.mediaOpenFileLarger", {
                      fileName: screenshot.fileName,
                    })}
                    data-testid="test-run-media-screenshot"
                    onClick={() => openLarger(screenshot.mediaId)}
                    sx={{
                      display: "block",
                      width: "100%",
                      border: 1,
                      borderColor: "divider",
                      borderRadius: 1,
                      overflow: "hidden",
                      "&:focus-visible": {
                        outline: 2,
                        outlineColor: "primary.main",
                      },
                    }}
                  >
                    <Box
                      component="img"
                      crossOrigin="anonymous"
                      loading="lazy"
                      src={screenshot.src}
                      alt={screenshot.fileName}
                      onError={() => markUnreadable(screenshot.mediaId)}
                      sx={{
                        display: "block",
                        width: "100%",
                        aspectRatio: "16 / 9",
                        objectFit: "contain",
                        bgcolor: "background.paper",
                      }}
                    />
                  </ButtonBase>
                  <FileName>{screenshot.fileName}</FileName>
                </Box>
              ))}
            </Box>
          )}
        </Box>
      )}

      {missing.map((file, index) => (
        <MediaRow
          key={file.mediaId ?? `${file.fileName}-${String(index)}`}
          fileName={file.fileName}
          note={t(
            file.mediaId === null
              ? "testRun.mediaNotSaved"
              : "testRun.mediaNoLongerAvailable",
          )}
          testId="test-run-media-missing"
        />
      ))}

      <TestRunMediaPlayer
        files={playable}
        openMediaId={openMediaId}
        onOpenMedia={setOpenMediaId}
        onUnreadable={markUnreadable}
        onClose={() => setOpenMediaId(null)}
      />
    </Stack>
  );
}

function MediaOnAnotherComputer({
  files,
}: {
  files: readonly TestReportMediaFile[];
}) {
  const { t } = useTranslation();

  return (
    <Stack
      component="section"
      aria-label={t("testRun.media")}
      data-testid="test-run-media-elsewhere"
      spacing={1}
    >
      <Typography variant="body2">{t("testRun.mediaElsewhere")}</Typography>
      {files.map((file, index) => (
        <MediaRow
          key={file.mediaId ?? `${file.fileName}-${String(index)}`}
          fileName={file.fileName}
          note={t(
            file.mediaId === null
              ? "testRun.mediaNotSaved"
              : isVideo(file)
                ? "testRun.mediaVideo"
                : "testRun.mediaScreenshot",
          )}
          testId="test-run-media-named"
        />
      ))}
    </Stack>
  );
}

function MediaRow({
  fileName,
  note,
  testId,
}: {
  fileName: string;
  note: string;
  testId: string;
}) {
  return (
    <Stack
      direction="row"
      justifyContent="space-between"
      spacing={1.5}
      data-testid={testId}
      sx={{
        px: 1.5,
        py: 1,
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        bgcolor: "background.paper",
      }}
    >
      <FileName>{fileName}</FileName>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ flexShrink: 0 }}
      >
        {note}
      </Typography>
    </Stack>
  );
}

function FileName({ children }: { children: string }) {
  return (
    <Typography
      variant="caption"
      sx={{ minWidth: 0, overflowWrap: "anywhere" }}
    >
      {children}
    </Typography>
  );
}
