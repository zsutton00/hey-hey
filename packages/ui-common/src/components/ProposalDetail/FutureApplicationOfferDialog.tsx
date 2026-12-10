import { FunctionalDialog as Dialog } from "../Modals/FunctionalDialog";
import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import CheckIcon from "@mui/icons-material/Check";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  DialogActions,
  DialogTitle,
  Stack,
  Tab,
  Tabs,
  Typography,
} from "@mui/material";
import { motion, transitions } from "../../animations";
import type { FutureApplicationOffer } from "../../api";
import { proposalsClient } from "../../clients/serviceClients";
import { reviewedUnappliedOffers } from "../../data/futureOffers/futureOfferCoordinator";
import { useProposal } from "../../data/hooks/useProposal";
import { proposalFutureApplicabilityKey } from "../../data/hooks/useProposalFutureApplicability";
import { useReducedMotion } from "../../hooks/useReducedMotion";
import { KEYS } from "../../i18n/keys";
import { UpdateProposal } from "../ProposalDispatchers/UpdateProposal";
import { FutureApplicationStatusContext } from "./FutureApplication";

/** How long the applied check mark stays in view before moving on. */
const ADVANCE_DELAY_MS = 400;

interface OfferDialogProps {
  organizationId: string;
  projectId: string;
  taskId: string;
  open: boolean;
  onClose: () => void;
}

/** Closing discards only local review state; later completion can offer again. */
export function FutureApplicationOfferDialog(props: OfferDialogProps) {
  return props.open ? <OpenFutureApplicationOfferDialog {...props} /> : null;
}

function OpenFutureApplicationOfferDialog({
  organizationId,
  projectId,
  taskId,
  onClose,
}: OfferDialogProps) {
  const id = useId();
  const [revisions, setRevisions] = useState<FutureApplicationOffer[]>([]);
  const [selected, setSelected] = useState<string>();
  const [applied, setApplied] = useState<Set<string>>(new Set());
  // The applied revision waiting to be moved on from, and the one moved to.
  const [advanceFrom, setAdvanceFrom] = useState<string>();
  const [advancedTo, setAdvancedTo] = useState<string>();
  const [statusTargets, setStatusTargets] = useState<
    Record<string, HTMLSpanElement | null>
  >({});
  const setStatusTarget = useCallback(
    (futureId: string, target: HTMLSpanElement | null) => {
      setStatusTargets((previous) => ({ ...previous, [futureId]: target }));
    },
    [],
  );
  const queryClient = useQueryClient();
  const offers = useQuery({
    queryKey: ["proposal-future-offers", organizationId, projectId, taskId],
    queryFn: async () => {
      const result = await proposalsClient.listProposalFutureOffers({
        organizationId,
        projectId,
        dependencyTaskId: taskId,
      });
      if (!result.data.data)
        throw new Error("Future offer response is missing");
      return reviewedUnappliedOffers(result.data.data);
    },
    staleTime: 0,
  });
  useEffect(() => {
    if (!offers.data) return;
    setRevisions((previous) => mergeOffers(previous, offers.data, applied));
    setSelected((previous) => previous ?? offers.data[0]?.futureId);
    if (!offers.isFetching && offers.data.length === 0 && applied.size === 0)
      onClose();
  }, [offers.data, offers.isFetching, applied, onClose]);
  const active = revisions.some((item) => item.futureId === selected)
    ? selected
    : revisions[0]?.futureId;
  useEffect(() => {
    if (!advanceFrom) return;
    const timer = setTimeout(() => {
      setAdvanceFrom(undefined);
      // The reviewer may have moved elsewhere while Apply was running.
      if (active !== advanceFrom) return;
      const next = nextUnapplied(revisions, applied, advanceFrom);
      if (next) {
        setSelected(next);
        setAdvancedTo(next);
      }
    }, ADVANCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [advanceFrom, active, revisions, applied]);
  // The focused Apply button is gone, so follow the move with keyboard focus.
  useEffect(() => {
    if (!advancedTo) return;
    document
      .querySelector<HTMLElement>(
        `[role="tab"][data-future-id="${advancedTo}"]`,
      )
      ?.focus();
  }, [advancedTo]);
  const remainingCount = revisions.filter(
    (offer) => !applied.has(offer.futureId),
  ).length;
  if (
    offers.isPending ||
    (offers.isSuccess && offers.data.length === 0 && applied.size === 0)
  )
    return null;
  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth={false}
      fullWidth
      aria-labelledby={`${id}-title`}
      data-testid="future-offer-dialog"
      slotProps={{
        paper: {
          sx: {
            width: "94vw",
            maxWidth: "78rem",
            height: "95dvh",
            maxHeight: "95dvh",
            m: { xs: 1, sm: 2 },
            overflow: "hidden",
          },
        },
      }}
    >
      <DialogTitle id={`${id}-title`}>Review future revisions</DialogTitle>
      <Typography sx={{ px: 3, pb: 2 }} variant="body2">
        Review the complete changes before making them live. Each revision
        applies separately.
      </Typography>
      {offers.error && (
        <Alert severity="error">
          Linked future revisions could not be loaded.
        </Alert>
      )}
      {revisions.length > 1 && (
        <Tabs
          value={active}
          onChange={(_, value: string) => {
            setSelected(value);
            setAdvancedTo(undefined);
          }}
          variant="scrollable"
          scrollButtons="auto"
          selectionFollowsFocus
          aria-label="Future revisions"
          sx={{ flexShrink: 0 }}
        >
          {revisions.map((offer, index) => (
            <Tab
              key={offer.futureId}
              value={offer.futureId}
              id={`${id}-tab-${index}`}
              aria-controls={`${id}-panel-${index}`}
              data-testid="future-offer-tab"
              data-future-id={offer.futureId}
              onClick={() => setAdvanceFrom(undefined)}
              label={
                <Stack alignItems="center">
                  <span>{offer.proposalTitle}</span>
                  <OfferTabStatus
                    futureId={offer.futureId}
                    setStatusTarget={setStatusTarget}
                    applied={applied.has(offer.futureId)}
                  />
                </Stack>
              }
            />
          ))}
        </Tabs>
      )}
      {revisions.map((offer, index) => (
        <OfferedFuture
          key={offer.futureId}
          {...{ organizationId, projectId, offer }}
          statusTarget={
            applied.has(offer.futureId) ? null : statusTargets[offer.futureId]
          }
          active={offer.futureId === active}
          entering={offer.futureId === advancedTo && offer.futureId === active}
          panelId={`${id}-panel-${index}`}
          tabId={revisions.length > 1 ? `${id}-tab-${index}` : undefined}
          onApplied={async () => {
            setApplied((previous) => new Set([...previous, offer.futureId]));
            // Applying one revision can change what another is based on.
            void queryClient.invalidateQueries({
              queryKey: [
                proposalFutureApplicabilityKey,
                organizationId,
                projectId,
              ],
            });
            await offers.refetch();
            setAdvanceFrom(offer.futureId);
          }}
        />
      ))}
      <DialogActions sx={{ flexShrink: 0 }}>
        <Button data-testid="future-offer-dismiss" onClick={onClose}>
          {remainingCount === 0
            ? "Close"
            : `Decide on ${remainingCount} ${remainingCount === 1 ? "proposal" : "proposals"} later`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Takes fresh offer data without moving any tab already on screen. */
function mergeOffers(
  previous: FutureApplicationOffer[],
  next: FutureApplicationOffer[],
  applied: Set<string>,
) {
  const fresh = new Map(next.map((offer) => [offer.futureId, offer]));
  const kept = previous.flatMap((offer) => {
    const update = fresh.get(offer.futureId);
    fresh.delete(offer.futureId);
    if (update) {
      return [update];
    }
    // Revisions applied in this review stay available for inspection.
    return applied.has(offer.futureId) ? [offer] : [];
  });
  return [...kept, ...fresh.values()];
}

/** The next unapplied revision in tab order, wrapping to the start. */
function nextUnapplied(
  revisions: FutureApplicationOffer[],
  applied: Set<string>,
  from: string,
) {
  const index = revisions.findIndex((offer) => offer.futureId === from);
  const inOrder = [...revisions.slice(index + 1), ...revisions.slice(0, index)];
  return inOrder.find((offer) => !applied.has(offer.futureId))?.futureId;
}

function OfferTabStatus({
  futureId,
  setStatusTarget,
  applied,
}: {
  futureId: string;
  setStatusTarget: (futureId: string, target: HTMLSpanElement | null) => void;
  applied: boolean;
}) {
  const { t } = useTranslation();
  const attach = useCallback(
    (target: HTMLSpanElement | null) => setStatusTarget(futureId, target),
    [futureId, setStatusTarget],
  );

  return (
    <Typography
      component="span"
      variant="caption"
      sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}
    >
      {applied ? (
        <>
          <CheckIcon fontSize="inherit" color="success" />
          {t(KEYS.futureRevisionRow.applied)}
        </>
      ) : (
        <span ref={attach} />
      )}
    </Typography>
  );
}

function OfferedFuture({
  organizationId,
  projectId,
  offer,
  statusTarget,
  active,
  entering,
  panelId,
  tabId,
  onApplied,
}: {
  organizationId: string;
  projectId: string;
  offer: FutureApplicationOffer;
  statusTarget: HTMLSpanElement | null | undefined;
  active: boolean;
  entering: boolean;
  panelId: string;
  tabId?: string;
  onApplied: () => Promise<void>;
}) {
  const { proposal, isLoading, error } = useProposal(
    organizationId,
    projectId,
    offer.proposalId,
  );
  const { t } = useTranslation();
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const reducedMotion = useReducedMotion();
  return (
    <Box
      component={motion.div}
      initial={false}
      animate={
        entering
          ? { opacity: [0, 1], x: [reducedMotion ? 0 : 30, 0] }
          : { opacity: 1, x: 0 }
      }
      transition={reducedMotion ? transitions.fast : transitions.medium}
      role={tabId ? "tabpanel" : "region"}
      id={panelId}
      aria-labelledby={tabId}
      aria-label={tabId ? undefined : offer.proposalTitle}
      hidden={!active}
      data-testid="future-offer"
      data-future-id={offer.futureId}
      sx={{
        display: active ? "flex" : "none",
        flexDirection: "column",
        minHeight: 0,
        flex: 1,
      }}
    >
      <Box
        sx={{
          overflow: "auto",
          minHeight: 0,
          flex: 1,
          px: { xs: 1, sm: 3 },
          py: 2,
        }}
      >
        {isLoading && (
          <CircularProgress aria-label="Loading revision changes" />
        )}
        {(error || (!isLoading && !proposal)) && (
          <Alert severity="error">Revision changes could not be loaded.</Alert>
        )}
        {proposal && (
          <UpdateProposal
            proposals={[proposal]}
            organizationId={organizationId}
            projectId={projectId}
            renderMode="future-review"
            diffDefaultViewMode="split"
            onApply={async () => {
              throw new Error(
                "Review approval is required before applying this revision",
              );
            }}
            onApplied={onApplied}
            renderFutureFooter={(content) =>
              footer
                ? createPortal(
                    <FutureApplicationStatusContext.Provider
                      value={
                        statusTarget
                          ? (status) => createPortal(t(status), statusTarget)
                          : null
                      }
                    >
                      {content}
                    </FutureApplicationStatusContext.Provider>,
                    footer,
                  )
                : null
            }
          />
        )}
      </Box>
      <Box
        ref={setFooter}
        data-testid="future-offer-actions"
        sx={{
          flexShrink: 0,
          maxHeight: "40dvh",
          overflow: "auto",
          borderTop: 1,
          borderColor: "divider",
          p: 2,
        }}
      />
    </Box>
  );
}
