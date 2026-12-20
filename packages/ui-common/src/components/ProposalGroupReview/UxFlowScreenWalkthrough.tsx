import React, { useEffect, useMemo, useState } from "react";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import { Link as RouterLink } from "react-router-dom";
import type { SvgIconProps } from "@mui/material";
import {
  Box,
  Breadcrumbs,
  ButtonBase,
  DialogTitle,
  IconButton,
  Link,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import type { UserFlowStepKind } from "../shared/diagramElementMetadata";
import { UserFlowStepCard } from "./UserFlowStepCard";
import {
  deriveIncomingScreen,
  deriveScreenNextOptions,
  goBack,
  goToScreen,
  groupScreenNextOptions,
  orderFlowScreenIds,
  type UxFlowShape,
  type WalkthroughTrail,
} from "./deriveScreenNextOptions";

const RAIL_WIDTH = 72;

/** Left/right arrows step through screens unless the person is typing. */
function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

const STEP_KIND_LABELS: Record<UserFlowStepKind, string | null> = {
  screen: null,
  described: "Described step",
  decision: "Decision",
};

/** What a step is and what it says, for steps that are not screens. */
export interface UserFlowStepDetails {
  kind: UserFlowStepKind;
  description: string | null;
}

/** An item a step links to, such as a task, Contract, Mockup or Diagram. */
export interface UserFlowStepLinkedItem {
  key: string;
  title: string;
  href: string;
  Icon: React.ComponentType<SvgIconProps>;
}

/**
 * One user flow step at a time. The step keeps nearly all the space; its
 * outgoing transitions sit behind a forward button on the right edge and the
 * step the person came from behind a back button on the left edge. Above it is
 * the path taken to reach it, and below it the items it links to.
 */
export const UxFlowScreenWalkthrough: React.FC<{
  flow: UxFlowShape;
  /** Positions saved on the Diagram, keyed by step id; they order the steps. */
  savedPositions: ReadonlyMap<string, { x: number; y: number }>;
  initialScreenId: string;
  /** Draws a screen step; other steps are drawn as cards here. */
  renderScreen: (screenId: string) => React.ReactNode;
  stepDetails: (stepId: string) => UserFlowStepDetails;
  /** Page of the screen's Mockup, or null when the step has no Mockup. */
  screenHref: (screenId: string) => string | null;
  linkedItems: (stepId: string) => readonly UserFlowStepLinkedItem[];
  /** Called when a link out of the walkthrough is followed, so the host can close. */
  onFollowScreenLink: () => void;
}> = ({
  flow,
  savedPositions,
  initialScreenId,
  renderScreen,
  stepDetails,
  screenHref,
  linkedItems,
  onFollowScreenLink,
}) => {
  const [trail, setTrail] = useState<WalkthroughTrail>([initialScreenId]);
  const [panelOpen, setPanelOpen] = useState(false);
  const screenId = trail[trail.length - 1];
  const orderedIds = useMemo(
    () => orderFlowScreenIds(flow, savedPositions),
    [flow, savedPositions],
  );
  const names = useMemo(
    () => new Map(flow.steps.map((step) => [step.id, step.name])),
    [flow],
  );
  const groups = useMemo(
    () => groupScreenNextOptions(deriveScreenNextOptions(flow, screenId)),
    [flow, screenId],
  );
  const optionCount = groups.reduce(
    (count, group) => count + group.options.length,
    0,
  );
  const onlyOption = optionCount === 1 ? groups[0].options[0] : null;
  const previousId = deriveIncomingScreen(trail);
  const position = orderedIds.indexOf(screenId) + 1;
  const currentHref = screenHref(screenId);
  const details = stepDetails(screenId);
  const kindLabel = STEP_KIND_LABELS[details.kind];
  const links = linkedItems(screenId);

  const show = (nextId: string) => {
    setTrail((current) => goToScreen(current, nextId));
    setPanelOpen(false);
  };

  const singleActionLabel = onlyOption?.actionLabel ?? null;
  const nextAccessibleName =
    optionCount === 0
      ? "No next options"
      : onlyOption === null
        ? "Next options"
        : singleActionLabel === null
          ? "Next"
          : `Next: ${singleActionLabel}`;
  const nextButton = (
    <IconButton
      disabled={optionCount === 0}
      onClick={() =>
        onlyOption === null
          ? setPanelOpen((open) => !open)
          : show(onlyOption.targetStepId)
      }
      aria-label={nextAccessibleName}
      aria-expanded={optionCount > 1 ? panelOpen : undefined}
      data-testid="ux-flow-next-button"
      sx={{
        width: 56,
        height: 56,
        bgcolor: "primary.main",
        color: "primary.contrastText",
        "&:hover": { bgcolor: "primary.dark" },
      }}
    >
      <ArrowForwardIcon fontSize="large" />
    </IconButton>
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) {
        return;
      }
      const step =
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      const nextId = orderedIds[orderedIds.indexOf(screenId) + step];
      if (step !== 0 && nextId !== undefined) {
        event.preventDefault();
        setTrail((current) => goToScreen(current, nextId));
        setPanelOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [orderedIds, screenId]);

  return (
    <Stack
      data-testid="ux-flow-walkthrough"
      sx={{ height: "100%", minHeight: 0 }}
    >
      <DialogTitle
        component="div"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          py: 1,
          borderBottom: 1,
          borderColor: "divider",
        }}
      >
        {currentHref === null ? (
          <Typography variant="subtitle1" fontWeight={600} noWrap>
            {names.get(screenId)}
          </Typography>
        ) : (
          <Link
            component={RouterLink}
            to={currentHref}
            onClick={onFollowScreenLink}
            variant="subtitle1"
            fontWeight={600}
            underline="hover"
            noWrap
            data-testid="ux-flow-screen-title-link"
          >
            {names.get(screenId)}
          </Link>
        )}
        <Typography
          variant="body2"
          color="text.secondary"
          noWrap
          data-testid="ux-flow-step-position"
        >
          {`Step ${position} of ${orderedIds.length}${kindLabel ? ` · ${kindLabel}` : ""}`}
        </Typography>
      </DialogTitle>
      <Breadcrumbs
        aria-label="Path taken"
        data-testid="ux-flow-path-taken"
        separator="›"
        maxItems={8}
        sx={{ px: 3, py: 0.75, typography: "caption", color: "text.secondary" }}
      >
        {trail.map((stepId, index) => (
          <Typography
            key={`${stepId}-${index}`}
            variant="caption"
            data-testid="ux-flow-path-step"
            data-step-id={stepId}
            fontWeight={index === trail.length - 1 ? 700 : undefined}
            color={index === trail.length - 1 ? "text.primary" : undefined}
          >
            {names.get(stepId)}
          </Typography>
        ))}
      </Breadcrumbs>
      <Box
        sx={{ position: "relative", flex: 1, minHeight: 0, display: "flex" }}
      >
        <Box
          sx={{
            width: RAIL_WIDTH,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {previousId === null ? null : (
            <Stack alignItems="center" spacing={0.75}>
              <IconButton
                onClick={() => {
                  setTrail(goBack);
                  setPanelOpen(false);
                }}
                aria-label={`Back to ${names.get(previousId) ?? "previous step"}`}
                data-testid="ux-flow-back-button"
                data-target-id={previousId}
                sx={{
                  width: 56,
                  height: 56,
                  bgcolor: "primary.main",
                  color: "primary.contrastText",
                  "&:hover": { bgcolor: "primary.dark" },
                }}
              >
                <ArrowBackIcon fontSize="large" />
              </IconButton>
              <Typography variant="caption" noWrap>
                Back
              </Typography>
            </Stack>
          )}
        </Box>
        <Box
          data-testid="ux-flow-screen"
          data-screen-id={screenId}
          sx={{ flex: 1, minWidth: 0, overflow: "auto", p: 2 }}
        >
          {details.kind === "screen" ? (
            renderScreen(screenId)
          ) : (
            <UserFlowStepCard
              kind={details.kind}
              name={names.get(screenId) ?? ""}
              description={details.description}
              size="walkthrough"
              choices={groups.flatMap((group) =>
                group.options.map((option) => ({
                  edgeId: option.edgeId,
                  label: option.actionLabel,
                  targetStepId: option.targetStepId,
                  targetName: option.targetName,
                })),
              )}
              onChoose={show}
            />
          )}
        </Box>
        <Box
          sx={{
            width: RAIL_WIDTH,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Stack alignItems="center" spacing={0.75}>
            {singleActionLabel === null ? (
              nextButton
            ) : (
              <Tooltip title={singleActionLabel} placement="left">
                {nextButton}
              </Tooltip>
            )}
            <Typography variant="caption" noWrap>
              {optionCount > 1 ? `Next (${optionCount})` : "Next"}
            </Typography>
          </Stack>
        </Box>
        {panelOpen && optionCount > 0 ? (
          <Paper
            elevation={6}
            data-testid="ux-flow-next-panel"
            sx={{
              position: "absolute",
              top: "50%",
              transform: "translateY(-50%)",
              right: RAIL_WIDTH,
              width: 320,
              maxWidth: `calc(100% - ${RAIL_WIDTH * 2}px)`,
              maxHeight: "calc(100% - 32px)",
              overflow: "auto",
              p: 1.5,
            }}
          >
            <Stack spacing={1.5}>
              {groups.map((group) => (
                <Box
                  key={group.role ?? "NONE"}
                  data-testid="ux-flow-next-group"
                  data-role={group.role ?? "NONE"}
                >
                  {group.title === null ? null : (
                    <Typography variant="overline" color="text.secondary">
                      {group.title}
                    </Typography>
                  )}
                  {group.options.map((option) => (
                    <ButtonBase
                      key={option.edgeId}
                      onClick={() => show(option.targetStepId)}
                      data-testid="ux-flow-next-option"
                      data-target-id={option.targetStepId}
                      sx={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        px: 1,
                        py: 0.75,
                        borderRadius: 1,
                        "&:hover": { bgcolor: "action.hover" },
                      }}
                    >
                      {option.actionLabel ? (
                        <Typography variant="body2" fontWeight={600}>
                          {option.actionLabel}
                        </Typography>
                      ) : null}
                      <Typography variant="caption" color="text.secondary">
                        {`→ ${option.targetName}`}
                      </Typography>
                    </ButtonBase>
                  ))}
                </Box>
              ))}
            </Stack>
          </Paper>
        ) : null}
      </Box>
      {links.length > 0 ? (
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          flexWrap="wrap"
          alignItems="center"
          data-testid="ux-flow-linked-items"
          sx={{ px: 3, py: 1, borderTop: 1, borderColor: "divider" }}
        >
          <Typography variant="caption" fontWeight={700} color="text.secondary">
            Linked to this step
          </Typography>
          {links.map(({ key, title, href, Icon }) => (
            <Link
              key={key}
              component={RouterLink}
              to={href}
              onClick={onFollowScreenLink}
              underline="none"
              data-testid="ux-flow-linked-item"
              sx={{
                display: "inline-flex",
                alignItems: "center",
                gap: 0.5,
                px: 1,
                py: 0.25,
                border: 1,
                borderColor: "divider",
                borderRadius: 1,
                typography: "caption",
                "&:hover": { borderColor: "primary.main" },
              }}
            >
              <Icon aria-hidden sx={{ fontSize: 16 }} />
              {title}
            </Link>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
};
