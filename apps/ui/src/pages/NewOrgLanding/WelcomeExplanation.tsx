import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Box, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";

import {
  BrandedCard,
  BrandedHeadline,
  MiniDemoPlayer,
} from "@hey-hey/ui-common/components";

import { type NewOrgLandingSectionId } from "./newOrgLandingFixture";
import { FeaturesScene } from "./scenes/FeaturesScene";
import { FollowupsScene } from "./scenes/FollowupsScene";
import { ProjectDescriptionScene } from "./scenes/ProjectDescriptionScene";

const SCENE_WIDTH = 1280;
const SCENE_HEIGHT = 720;
interface SectionScaffold {
  /** Stable id used as the MiniDemoScene id and as a test hook. */
  id: NewOrgLandingSectionId;
  /** Description shown alongside the player. */
  caption: string;
  /**
   * Scene content rendered inside the `MiniDemoPlayer`. Each section provides
   * its own composed node so per-section animations can diverge without the
   * page wiring needing to know the shape.
   */
  sceneContent: ReactNode;
  /** How long the scene is on screen at full opacity. */
  durationMs: number;
}

const useSections = (): SectionScaffold[] => {
  const { t } = useTranslation();
  return useMemo(
    () => [
      {
        id: "project-description",
        caption: t(
          "newOrgLanding.sections.projectDescription.caption",
          "Describe your project — more detail is better, but a paragraph is enough to get started.",
        ),
        sceneContent: (
          <ProjectDescriptionScene
            sceneWidth={SCENE_WIDTH}
            sceneHeight={SCENE_HEIGHT}
          />
        ),
        durationMs: 4200,
      },
      {
        id: "followups",
        caption: t(
          "newOrgLanding.sections.followups.caption",
          "We'll ask follow-up questions to understand goals; you can answer N/A to skip any question you don't want to answer.",
        ),
        sceneContent: (
          <FollowupsScene sceneWidth={SCENE_WIDTH} sceneHeight={SCENE_HEIGHT} />
        ),
        durationMs: 4200,
      },
      {
        id: "features",
        caption: t(
          "newOrgLanding.sections.features.caption",
          "At the end of the conversation, Hey Hey breaks the project down into a starter set of features.",
        ),
        sceneContent: (
          <FeaturesScene sceneWidth={SCENE_WIDTH} sceneHeight={SCENE_HEIGHT} />
        ),
        durationMs: 5400,
      },
    ],
    [t],
  );
};

export function WelcomeExplanation({
  index,
  heading,
  notice,
}: {
  index: number;
  heading: ReactNode;
  notice?: ReactNode;
}) {
  const sections = useSections();
  const section = sections[index];
  const playerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const frame = playerRef.current;
    if (!frame) {
      return;
    }
    const measure = () => {
      const { width, height } = frame.getBoundingClientRect();
      setWidth(
        Math.floor(Math.min(width, (height * SCENE_WIDTH) / SCENE_HEIGHT, 720)),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  if (!section) {
    return null;
  }

  return (
    <Stack
      alignItems="center"
      sx={{ flex: 1, minHeight: 0, width: "100%" }}
      data-testid={`new-org-landing-section-${section.id}`}
    >
      <BrandedHeadline>{heading}</BrandedHeadline>
      <BrandedCard
        sx={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minHeight: 120,
          width: "100%",
          maxWidth: 768,
          p: { xs: 1, sm: 2 },
        }}
      >
        <Typography
          data-testid="welcome-explanation-caption"
          sx={{
            color: "var(--branded-line)",
            maxWidth: "32rem",
            mx: "auto",
            mb: 1.5,
            textAlign: "center",
          }}
        >
          {section.caption}
        </Typography>
        <Box
          ref={playerRef}
          sx={{
            flex: 1,
            minHeight: 0,
            width: "100%",
            display: "grid",
            placeItems: "center",
          }}
        >
          <MiniDemoPlayer
            scenes={[
              {
                id: section.id,
                content: section.sceneContent,
                durationMs: section.durationMs,
              },
            ]}
            loop
            sceneWidth={SCENE_WIDTH}
            sceneHeight={SCENE_HEIGHT}
            containerWidth={width}
          />
        </Box>
        {notice}
      </BrandedCard>
    </Stack>
  );
}
