import { Alert, Box, Link, Stack, Typography } from "@mui/material";
import { type FC, useEffect, useMemo, useRef, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import {
  InlineVisualReportPayloadFidelityEnum,
  type InlineVisualReportPayload,
} from "../../../api";
import { usePathService } from "../../../contexts";
import { buildEntityHref } from "../../../utils/buildEntityHref";
import { log } from "../../../utils/logger";
import {
  buildHtmlCssHeightScript,
  HTML_CSS_CONTENT_SIZED_CSS,
  readHtmlCssHeight,
} from "../../shared/htmlCssHeightRuntime";
import type { HtmlCssHostRuntime } from "../../shared/htmlCssSketchTheme";
import { IsolatedHtmlCssDocument } from "../../shared/IsolatedHtmlCssDocument";
import type { ReportRendererProps } from "./rendererContract";
import type { ReportViewerTitleLink } from "./ReportViewerFrame";

/** Height used until the frame reports its measured height. */
const INITIAL_HEIGHT = 120;

/** Stops viewport-relative authored sizes from growing the frame forever. */
const MAXIMUM_HEIGHT = 10_000;

const PRESENTATION_BY_FIDELITY = {
  [InlineVisualReportPayloadFidelityEnum.Sketch]: {
    label: "Sketch",
    theme: "sketch",
  },
  [InlineVisualReportPayloadFidelityEnum.Accurate]: {
    label: "Accurate preview",
    theme: "modern",
  },
} as const;

const createHeightRuntime = (
  nonce: string,
  channelToken: string,
): HtmlCssHostRuntime => ({
  nonce,
  css: HTML_CSS_CONTENT_SIZED_CSS,
  script: `(() => {${buildHtmlCssHeightScript(JSON.stringify(channelToken))}
  })();`,
});

/** Saved data can predate or outlive this client, so check what is drawn. */
const isRenderableVisual = (payload: InlineVisualReportPayload): boolean =>
  Object.prototype.hasOwnProperty.call(
    PRESENTATION_BY_FIDELITY,
    payload.fidelity,
  ) &&
  typeof payload.html === "string" &&
  payload.html.length > 0 &&
  typeof payload.css === "string";

const VisualFrame: FC<{
  payload: InlineVisualReportPayload;
  testId: string;
}> = ({ payload, testId }) => {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [channelToken] = useState(() => crypto.randomUUID());
  const [nonce] = useState(() => crypto.randomUUID());
  const [height, setHeight] = useState(INITIAL_HEIGHT);
  const runtime = useMemo(
    () => createHeightRuntime(nonce, channelToken),
    [nonce, channelToken],
  );
  const { label, theme } = PRESENTATION_BY_FIDELITY[payload.fidelity];

  useEffect(() => {
    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const measured = readHtmlCssHeight(event.data, channelToken);
      if (measured !== null) setHeight(Math.min(measured, MAXIMUM_HEIGHT));
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [channelToken]);

  return (
    <IsolatedHtmlCssDocument
      ref={frameRef}
      runtime={runtime}
      title={`${label} visual`}
      testId={`${testId}-frame`}
      html={payload.html}
      css={payload.css}
      presentationStyle={theme}
      // The border is outside the measured content height.
      sx={{
        display: "block",
        boxSizing: "content-box",
        width: "calc(100% - 2px)",
        height,
        border: 1,
        borderColor: "divider",
      }}
    />
  );
};

export interface InlineVisualReportProps extends ReportRendererProps<InlineVisualReportPayload> {
  /** Set where the visual stands alone in a reply and needs a way to open it. */
  titleLink?: ReportViewerTitleLink;
}

export const InlineVisualReport: FC<InlineVisualReportProps> = ({
  payload,
  report,
  reportTestId,
  titleLink,
}) => {
  const pathService = usePathService();
  const testId = `${reportTestId}-inline-visual`;
  const isRenderable = isRenderableVisual(payload);
  const href = titleLink
    ? buildEntityHref(pathService, titleLink.projectId, {
        entityType: "report",
        entityId: titleLink.entityId,
      })
    : undefined;

  useEffect(() => {
    if (!isRenderable) {
      log.warn("ui", "Inline visual payload cannot be rendered", {
        reportId: report.id,
        schemaVersion: report.schemaVersion,
        fidelity: payload.fidelity,
      });
    }
  }, [isRenderable, payload.fidelity, report.id, report.schemaVersion]);

  return (
    <Stack data-testid={testId} spacing={0.5} sx={{ width: "100%" }}>
      <Box sx={{ display: "flex", gap: 1, alignItems: "baseline" }}>
        {isRenderable ? (
          <Typography
            variant="caption"
            color="text.secondary"
            data-testid={`${testId}-fidelity`}
          >
            {PRESENTATION_BY_FIDELITY[payload.fidelity].label}
          </Typography>
        ) : null}
        {titleLink && href ? (
          <Link
            component={RouterLink}
            to={href}
            variant="caption"
            data-testid={`${testId}-open`}
          >
            {titleLink.title} ↗
          </Link>
        ) : null}
      </Box>
      {isRenderable ? (
        <VisualFrame payload={payload} testId={testId} />
      ) : (
        <Alert severity="warning" data-testid={`${testId}-unavailable`}>
          This visual cannot be displayed.
        </Alert>
      )}
    </Stack>
  );
};
