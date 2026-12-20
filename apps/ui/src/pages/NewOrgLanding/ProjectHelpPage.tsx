import { Box } from "@mui/material";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import React from "react";
import { useLocation } from "react-router-dom";

import { DeepHelpView, IntroHelpView } from "@hey-hey/ui-common/components";
import { useProject } from "@hey-hey/ui-common/data";

import {
  SegmentedToggle,
  type Segment,
} from "../../components/SegmentedToggle";
import { ProjectHelpProvider } from "../Project/help/ProjectHelpProvider";
import { isSelectedExistingWorkProject } from "../Project/help/projectSetupRoute";
import { markProjectGuideOpened } from "../Project/help/projectGuideOpenedStorage";
import { GETTING_STARTED_GUIDE_ELEMENT_ID } from "../Project/help/useHelpRoutingCapability";

interface ProjectHelpPageProps {
  organizationId: string;
  projectId: string;
}

const projectHelpSections = ["getting-started", "help"] as const;
type ProjectHelpSection = (typeof projectHelpSections)[number];

const projectHelpSegments: readonly Segment<ProjectHelpSection>[] = [
  { value: "getting-started", label: "Getting started" },
  { value: "help", label: "Help" },
];

/**
 * Marks the Getting started guide as read once the reader reaches it: when
 * they follow a link to the guide, or when it first scrolls into view.
 * Opening the subtab alone does not count.
 */
const useGuideReached = (
  guideRef: React.RefObject<HTMLElement | null>,
  isGuideShown: boolean,
  projectId: string,
): void => {
  const { hash } = useLocation();
  const isGuideLinked = hash === `#${GETTING_STARTED_GUIDE_ELEMENT_ID}`;

  React.useEffect(() => {
    const guide = guideRef.current;
    if (!isGuideShown || !guide) {
      return;
    }

    if (isGuideLinked) {
      guide.scrollIntoView({ block: "start" });
      markProjectGuideOpened(projectId);
      return;
    }

    // Environments without IntersectionObserver (jsdom) can't tell whether
    // the guide was seen, so only a followed link counts there.
    if (typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        markProjectGuideOpened(projectId);
        observer.disconnect();
      }
    });
    observer.observe(guide);

    return () => observer.disconnect();
  }, [guideRef, isGuideLinked, isGuideShown, projectId]);
};

/** In-project Help: Getting started (setup steps, then the guide) and Help. */
export const ProjectHelpPage: React.FC<ProjectHelpPageProps> = ({
  organizationId,
  projectId,
}) => {
  const { data: project } = useProject(organizationId, projectId, {
    preferStale: true,
  });
  const isSelectedExistingWork = isSelectedExistingWorkProject(project);
  const excludedTopicIds = isSelectedExistingWork
    ? ["features-ready"]
    : undefined;
  const [helpSection, setHelpSection] = useQueryState(
    "helpSubTab",
    parseAsStringLiteral(projectHelpSections).withDefault("getting-started"),
  );
  const activeSection: ProjectHelpSection = projectHelpSections.includes(
    helpSection as ProjectHelpSection,
  )
    ? (helpSection as ProjectHelpSection)
    : "getting-started";
  const isGettingStarted = activeSection === "getting-started";

  const guideRef = React.useRef<HTMLDivElement>(null);
  useGuideReached(guideRef, isGettingStarted, projectId);

  return (
    <ProjectHelpProvider organizationId={organizationId} projectId={projectId}>
      <Box
        sx={{
          width: "100%",
        }}
      >
        <Box sx={{ mb: 3, maxWidth: "100%", minWidth: 0 }}>
          <SegmentedToggle
            segments={projectHelpSegments}
            value={activeSection}
            onChange={(value) =>
              void setHelpSection(value, { history: "push" })
            }
            mobileDropdown
          />
        </Box>
        {isGettingStarted ? (
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              width: "100%",
            }}
          >
            <IntroHelpView
              variant={isSelectedExistingWork ? "existing-work" : "generic"}
            />
            <Box
              ref={guideRef}
              id={GETTING_STARTED_GUIDE_ELEMENT_ID}
              data-testid="getting-started-guide"
              sx={{
                display: "flex",
                justifyContent: "center",
                width: "100%",
                mt: 4,
                scrollMarginTop: 16,
              }}
            >
              <DeepHelpView
                rootSection="getting-started"
                excludedTopicIds={excludedTopicIds}
              />
            </Box>
          </Box>
        ) : (
          <Box
            sx={{ display: "flex", justifyContent: "center", width: "100%" }}
          >
            <DeepHelpView
              rootSection="help"
              excludedTopicIds={excludedTopicIds}
            />
          </Box>
        )}
      </Box>
    </ProjectHelpProvider>
  );
};
