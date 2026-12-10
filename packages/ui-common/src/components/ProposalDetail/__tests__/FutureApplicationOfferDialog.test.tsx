import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useContext, type ReactNode } from "react";
import { useProposalFutureApplicability } from "../../../data/hooks/useProposalFutureApplicability";
import { FutureApplicationStatusContext } from "../FutureApplication";
import { getApplicationStatus } from "../FutureRevisionRowStatus";
import userEvent from "@testing-library/user-event";
import type { FutureApplicationOffer, ProposalResponseDto } from "../../../api";
import { FutureApplicationOfferDialog } from "../FutureApplicationOfferDialog";
import "../../../i18n";

const api = vi.hoisted(() => ({
  offers: vi.fn(),
  future: vi.fn(),
  apply: vi.fn(),
  readiness: vi.fn(),
}));
vi.mock("../../../clients/serviceClients", () => ({
  proposalsClient: {
    listProposalFutureOffers: api.offers,
    getProposalFuture: api.future,
    getProposalFutureApplicability: api.readiness,
  },
}));
vi.mock("../../../data/hooks/useProposal", () => ({
  useProposal: (_org: string, _project: string, proposalId: string) => ({
    proposal: {
      id: proposalId,
      title: proposalId,
      reviewedFuture: {
        organizationId: "org",
        projectId: "project",
        id: proposalId,
        revision: 1,
        outcome: "STAGED",
        completionEligibility: { eligible: true, blockers: [] },
      },
    },
    isLoading: false,
    error: null,
  }),
}));
vi.mock("../../ProposalDispatchers/UpdateProposal", () => ({
  UpdateProposal: ({
    proposals,
    onApplied,
    renderFutureFooter,
  }: {
    proposals: ProposalResponseDto[];
    onApplied: () => Promise<void>;
    renderFutureFooter: (content: React.ReactNode) => React.ReactNode;
  }) => {
    const future = proposals[0].reviewedFuture ?? undefined;
    const applicability = useProposalFutureApplicability(future);
    return (
      <>
        <p>Complete changes for {proposals[0].id}</p>
        {renderFutureFooter(
          <MockApplyStatus status={getApplicationStatus(future, applicability)}>
            <button
              data-testid="future-apply"
              onClick={async () => {
                api.apply(proposals[0].id);
                await onApplied();
              }}
            >
              Apply
            </button>
          </MockApplyStatus>,
        )}
      </>
    );
  },
}));

function MockApplyStatus({
  status,
  children,
}: {
  status: ReturnType<typeof getApplicationStatus>;
  children: ReactNode;
}) {
  const renderStatus = useContext(FutureApplicationStatusContext);
  return (
    <>
      {renderStatus?.(status) ?? null}
      {children}
    </>
  );
}

const offer: FutureApplicationOffer = {
  futureId: "future",
  proposalId: "proposal",
  proposalTitle: "Reviewed knowledge",
  targetEntityType: "DESIGN_DOC",
  targetEntityId: "doc",
  applicability: {
    revision: 1,
    canApply: true,
    blockers: [],
    completionEligibility: { eligible: true, blockers: [] },
  },
};

/** Live readiness: the listed proposals still wait on linked work. */
function waitingOn(...proposalIds: string[]) {
  api.readiness.mockImplementation(
    async ({ futureId }: { futureId: string }) => ({
      data: {
        data: {
          revision: 1,
          canApply: !proposalIds.includes(futureId),
          blockers: proposalIds.includes(futureId)
            ? ["COMPLETION_INCOMPLETE"]
            : [],
        },
      },
    }),
  );
}

const revision = (key: string, title: string): FutureApplicationOffer => ({
  ...offer,
  futureId: key,
  proposalId: `${key}-proposal`,
  proposalTitle: title,
});

/** Offers three revisions; each Apply drops that one from the server's list. */
function offerThree() {
  let remaining = [
    revision("a", "First"),
    revision("b", "Second"),
    revision("c", "Third"),
  ];
  api.offers.mockImplementation(async () => ({ data: { data: remaining } }));
  api.apply.mockImplementation((proposalId: string) => {
    remaining = remaining.filter((item) => item.proposalId !== proposalId);
  });
}

const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
const selectedTab = () => screen.getByRole("tab", { selected: true });
const applyShown = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(within(screen.getByRole("tabpanel")).getByTestId("future-apply"));
const pastPause = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 600)));

function mount(open = true, onClose = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <FutureApplicationOfferDialog
        organizationId="org"
        projectId="project"
        taskId="task"
        open={open}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return client;
}

describe("FutureApplicationOfferDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.offers.mockResolvedValue({ data: { data: [offer] } });
    api.future.mockResolvedValue({ data: { data: { id: "future" } } });
    api.apply.mockReset();
    waitingOn();
  });

  it("offers linked futures without applying until the user chooses Apply", async () => {
    mount();
    await screen.findByText("Review future revisions");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(
      await screen.findByText("Complete changes for proposal"),
    ).toBeVisible();
    expect(api.offers).toHaveBeenCalledWith({
      organizationId: "org",
      projectId: "project",
      dependencyTaskId: "task",
    });
    await screen.findByTestId("future-apply");
    expect(api.apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("future-apply"));
    expect(api.apply).toHaveBeenCalledTimes(1);
  });

  it("selects title/readiness tabs with the keyboard and keeps applied revisions reviewable", async () => {
    const user = userEvent.setup();
    api.offers.mockResolvedValue({
      data: {
        data: [
          offer,
          {
            ...offer,
            futureId: "second",
            proposalId: "second-proposal",
            proposalTitle: "Activity diagram",
            applicability: {
              ...offer.applicability,
              canApply: false,
              blockers: ["COMPLETION_INCOMPLETE"],
            },
          },
        ],
      },
    });
    waitingOn("second-proposal");
    mount();
    const first = await screen.findByRole("tab", {
      name: "Reviewed knowledge Ready to apply",
    });
    const second = await screen.findByRole("tab", {
      name: "Activity diagram Waiting for linked work",
    });
    await user.click(first);
    await user.keyboard("{ArrowRight}");
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByText("Complete changes for second-proposal"),
    ).toBeVisible();
    await user.keyboard("{ArrowLeft}");
    waitingOn();
    api.offers.mockResolvedValue({
      data: {
        data: [
          {
            ...offer,
            futureId: "second",
            proposalId: "second-proposal",
            proposalTitle: "Activity diagram",
          },
        ],
      },
    });
    await user.click(
      within(screen.getByRole("tabpanel")).getByTestId("future-apply"),
    );
    expect(api.apply).toHaveBeenCalledWith("proposal");
    expect(
      await screen.findByRole("tab", { name: "Reviewed knowledge Applied" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Complete changes for proposal")).toBeVisible();
    await user.click(
      await screen.findByRole("tab", {
        name: "Activity diagram Ready to apply",
      }),
    );
    expect(
      screen.getByText("Complete changes for second-proposal"),
    ).toBeVisible();
  });

  it("dismisses without applying", async () => {
    const onClose = vi.fn();
    mount(true, onClose);
    fireEvent.click(await screen.findByTestId("future-offer-dismiss"));
    expect(onClose).toHaveBeenCalled();
    expect(api.apply).not.toHaveBeenCalled();
  });

  it("counts remaining decisions across tabs and offers Close after the last Apply", async () => {
    const user = userEvent.setup();
    const second = {
      ...offer,
      futureId: "second",
      proposalId: "second-proposal",
      proposalTitle: "Second revision",
    };
    api.offers.mockResolvedValue({ data: { data: [offer, second] } });
    const onClose = vi.fn();
    mount(true, onClose);
    expect(
      await screen.findByRole("button", {
        name: "Decide on 2 proposals later",
      }),
    ).toBeVisible();
    api.offers.mockResolvedValue({ data: { data: [second] } });
    await user.click(
      within(screen.getByRole("tabpanel")).getByTestId("future-apply"),
    );
    expect(
      await screen.findByRole("button", {
        name: "Decide on 1 proposal later",
      }),
    ).toBeVisible();
    await user.click(
      await screen.findByRole("tab", {
        name: "Second revision Ready to apply",
      }),
    );
    api.offers.mockResolvedValue({ data: { data: [] } });
    await user.click(
      within(screen.getByRole("tabpanel")).getByTestId("future-apply"),
    );
    const close = await screen.findByRole("button", {
      name: "Close",
      exact: true,
    });
    expect(
      screen.getByText("Complete changes for second-proposal"),
    ).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.apply.mock.calls).toEqual([["proposal"], ["second-proposal"]]);
  });

  it("keeps tab order and moves on, even to a blocked revision, then wraps back", async () => {
    const user = userEvent.setup();
    offerThree();
    waitingOn("c-proposal");
    mount();
    await user.click(await screen.findByRole("tab", { name: /Second/ }));
    await applyShown(user);
    await waitFor(() => expect(selectedTab()).toHaveTextContent("Third"));
    expect(selectedTab()).toHaveTextContent("Waiting for linked work");
    expect(selectedTab()).toHaveFocus();
    expect(tabNames()).toEqual([
      "FirstReady to apply",
      "SecondApplied",
      "ThirdWaiting for linked work",
    ]);
    expect(
      screen.getByRole("tab", { name: /Second/ }).querySelector("svg"),
    ).not.toBeNull();

    await applyShown(user);
    await waitFor(() => expect(selectedTab()).toHaveTextContent("First"));
    expect(api.apply.mock.calls).toEqual([["b-proposal"], ["c-proposal"]]);

    // The last one stays put and offers Close.
    await applyShown(user);
    await screen.findByRole("button", { name: "Close", exact: true });
    await pastPause();
    expect(selectedTab()).toHaveTextContent("First");
    expect(api.apply).toHaveBeenCalledTimes(3);
  });

  it("stays on the tab the reviewer picks during the pause", async () => {
    const user = userEvent.setup();
    offerThree();
    mount();
    await screen.findByRole("tab", { name: "First Ready to apply" });
    await applyShown(user);
    await screen.findByRole("tab", { name: "First Applied" });
    await user.click(screen.getByRole("tab", { name: /Third/ }));
    await pastPause();
    expect(selectedTab()).toHaveTextContent("Third");
  });

  it("updates a tab label when Refresh finds that Apply is now available", async () => {
    offerThree();
    waitingOn("a-proposal");
    const client = mount();
    await screen.findByRole("tab", {
      name: "First Waiting for linked work",
    });
    waitingOn();
    await act(() =>
      client.refetchQueries({ queryKey: ["proposal-future-applicability"] }),
    );
    expect(
      await screen.findByRole("tab", { name: "First Ready to apply" }),
    ).toBeVisible();
  });

  it("shows nothing when closed or when no unapplied futures remain", async () => {
    mount(false);
    expect(api.offers).not.toHaveBeenCalled();
    api.offers.mockResolvedValue({ data: { data: [] } });
    const onClose = vi.fn();
    mount(true, onClose);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
