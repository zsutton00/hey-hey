import { act, cleanup, renderHook } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageStatus, MessageType } from "../../../../api";
import type { ConversationMessage } from "../../../../types/conversation";
import log from "../../../../utils/logger";
import {
  useConversationScrolling,
  type ConversationScrollPolicy,
} from "../useConversationScrolling";
import {
  makeScrollable,
  stubIntersections,
  stubStackedLayout,
} from "./stackedLayout";

const message = (
  id: string,
  state: ConversationMessage["state"] = "completed",
): ConversationMessage => ({
  message: {
    id,
    conversationId: "conversation",
    projectId: "project",
    type: MessageType.System,
    status: MessageStatus.Completed,
    data: { type: "QUESTIONS" },
    createdAt: `2026-01-01T00:00:0${id.at(-1)}Z`,
    awaitingResponse: false,
    responses: [],
  },
  state,
  canEdit: false,
});

/** Message id to the heights of its blocks. */
type Thread = Record<string, number[]>;

const block = (height: number): HTMLElement => {
  const element = document.createElement("section");
  element.dataset.height = String(height);
  return element;
};
const addMessage = (owner: HTMLElement, id: string, heights: number[]) => {
  const element = document.createElement("article");
  element.dataset.messageId = id;
  element.append(...heights.map(block));
  owner.append(element);
};

let intersect: ReturnType<typeof stubIntersections>;

function openPage(
  thread: Thread,
  {
    conversationId = "conversation",
    refreshed = true,
    policy = {},
  }: {
    conversationId?: string;
    refreshed?: boolean;
    policy?: Partial<Extract<ConversationScrollPolicy, { mode: "owned" }>>;
  } = {},
) {
  const owner = document.createElement("main");
  makeScrollable(owner);
  document.body.append(owner);
  Object.entries(thread).forEach(([id, heights]) =>
    addMessage(owner, id, heights),
  );

  const ownerRef: RefObject<HTMLElement | null> = { current: owner };
  const view = renderHook(
    (props: { ids: string[]; refreshed: boolean }) =>
      useConversationScrolling({
        scrollPolicy: { mode: "owned", ownerRef, ...policy },
        conversationTimeline: props.ids.map((id) => message(id)),
        conversationId,
        messagesRefreshed: props.refreshed,
      }),
    { initialProps: { ids: Object.keys(thread), refreshed } },
  );
  act(() => vi.advanceTimersByTime(20));

  return {
    owner,
    ...view,
    leave: () => {
      // The layout clears its ref before the conversation is taken down.
      ownerRef.current = null;
      view.unmount();
      owner.remove();
    },
  };
}

const LONG: Thread = { m1: [300, 500, 400], m2: [200, 900, 700] };

describe("returning to a conversation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubStackedLayout();
    intersect = stubIntersections();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    sessionStorage.clear();
    document.body.replaceChildren();
  });

  it("opens at the top of the final message, below pinned bars", () => {
    expect(openPage(LONG).owner.scrollTop).toBe(1200);
    cleanup();
    sessionStorage.clear();
    expect(
      openPage(LONG, { policy: { coveredTop: () => 100 } }).owner.scrollTop,
    ).toBe(1100);
  });

  it("skips a final message that displays nothing", () => {
    expect(openPage({ ...LONG, m3: [] }).owner.scrollTop).toBe(1200);
  });

  describe("when the messages are loaded but not yet refreshed", () => {
    const refreshWith = async (
      { owner, rerender }: ReturnType<typeof openPage>,
      added: Thread,
    ) => {
      await act(async () =>
        Object.entries(added).forEach(([id, heights]) =>
          addMessage(owner, id, heights),
        ),
      );
      rerender({ ids: ["m1", "m2", ...Object.keys(added)], refreshed: true });
    };
    const leaveAt = (scrollTop: number) => {
      const page = openPage(LONG);
      page.owner.scrollTop = scrollTop;
      page.leave();
    };

    it("shows them at once, then moves once to a newer final message", async () => {
      const page = openPage(LONG, { refreshed: false });
      expect(page.result.current.initialScrollReady).toBe(true);
      expect(page.owner.scrollTop).toBe(1200);

      await refreshWith(page, { m3: [800] });
      expect(page.owner.scrollTop).toBe(3000);

      await act(async () => addMessage(page.owner, "m4", [900]));
      page.rerender({ ids: ["m1", "m2", "m3", "m4"], refreshed: true });
      expect(page.owner.scrollTop).toBe(3000);
    });

    it("shows a finished reader their place, then the first new message", async () => {
      leaveAt(2400);
      const page = openPage(LONG, { refreshed: false });
      expect(page.result.current.initialScrollReady).toBe(true);
      expect(page.owner.scrollTop).toBe(2400);

      await refreshWith(page, { m3: [800], m4: [900] });
      expect(page.owner.scrollTop).toBe(3000);
    });

    it("stays put when the refresh brings nothing new", async () => {
      leaveAt(2400);
      const page = openPage(LONG, { refreshed: false });
      await refreshWith(page, {});
      expect(page.owner.scrollTop).toBe(2400);
    });

    it("does not move a reader who has already scrolled", async () => {
      leaveAt(2400);
      const page = openPage(LONG, { refreshed: false });
      page.owner.scrollTop = 500;
      page.owner.dispatchEvent(new Event("scroll"));

      await refreshWith(page, { m3: [800] });
      expect(page.owner.scrollTop).toBe(500);
      act(() => intersect(false));
      expect(page.result.current.hasNewMessagesBelow).toBe(true);
    });
  });

  it("returns to the same block when content above it has changed height", () => {
    const first = openPage(LONG);
    first.owner.scrollTop = 1600;
    first.leave();

    // 200px into the second message's 900px block.
    const { owner, result } = openPage({
      m1: [900, 500, 400],
      m2: [350, 900, 700],
    });
    expect(owner.scrollTop).toBe(1800 + 350 + 200);
    act(() => vi.advanceTimersByTime(20));
    expect(result.current.hasNewMessagesBelow).toBe(false);
  });

  it("keeps a partway place and offers new messages until they are seen", () => {
    const first = openPage(LONG);
    first.owner.scrollTop = 400;
    first.leave();

    const second = openPage({ ...LONG, m3: [800] });
    expect(second.owner.scrollTop).toBe(400);
    act(() => intersect(false));
    expect(second.result.current.hasNewMessagesBelow).toBe(true);
    second.leave();

    // Leaving without looking keeps them new.
    const third = openPage({ ...LONG, m3: [800] });
    act(() => intersect(false));
    expect(third.result.current.hasNewMessagesBelow).toBe(true);
    act(() => third.result.current.showNewMessages());
    expect(third.owner.scrollTop).toBe(3000);
    expect(third.result.current.hasNewMessagesBelow).toBe(false);
    third.owner.scrollTop = 400;
    third.leave();

    const fourth = openPage({ ...LONG, m3: [800] });
    expect(fourth.owner.scrollTop).toBe(400);
    act(() => intersect(false));
    expect(fourth.result.current.hasNewMessagesBelow).toBe(false);
  });

  it("lands on the first new message after the reader had reached the end", () => {
    const first = openPage(LONG);
    first.owner.scrollTop = 2400;
    first.leave();

    const page = openPage({ ...LONG, m3: [800], m4: [900] });
    expect(page.owner.scrollTop).toBe(3000);
    act(() => intersect(true));
    expect(page.result.current.hasNewMessagesBelow).toBe(false);
  });

  it("opens at the final message when the remembered one is not loaded", () => {
    const first = openPage(LONG);
    first.owner.scrollTop = 100;
    first.leave();

    expect(openPage({ m2: LONG.m2, m3: [800] }).owner.scrollTop).toBe(1800);
  });

  it("remembers the place across a reload", () => {
    const first = openPage(LONG);
    first.owner.scrollTop = 700;
    window.dispatchEvent(new Event("pagehide"));
    first.owner.scrollTop = 0;

    expect(sessionStorage).toHaveLength(1);
    expect(openPage(LONG).owner.scrollTop).toBe(700);
  });

  it("keeps places apart, and an unreadable one affects only its conversation", () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    for (const [conversationId, scrollTop] of [
      ["one", 400],
      ["two", 700],
    ] as const) {
      const page = openPage(LONG, { conversationId });
      page.owner.scrollTop = scrollTop;
      page.leave();
    }
    const [keyOfOne] = Object.keys(sessionStorage).filter((key) =>
      key.endsWith("one"),
    );
    sessionStorage.setItem(keyOfOne, "{broken");

    expect(openPage(LONG, { conversationId: "one" }).owner.scrollTop).toBe(
      1200,
    );
    expect(openPage(LONG, { conversationId: "two" }).owner.scrollTop).toBe(700);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "conversation_viewer",
      expect.any(String),
      expect.objectContaining({ conversationId: "one" }),
    );
  });

  describe("when the block being read loads late", () => {
    const leaveInLateBlock = () => {
      const page = openPage(LONG);
      page.owner.scrollTop = 1600;
      page.leave();
    };
    const loadReport = (owner: HTMLElement) =>
      act(async () => {
        owner.lastElementChild?.replaceChildren(...LONG.m2.map(block));
      });

    it("finishes restoring once it appears, then stops for good", async () => {
      leaveInLateBlock();
      const { owner, result } = openPage({ ...LONG, m2: [50] });
      expect(result.current.initialScrollReady).toBe(true);

      await loadReport(owner);
      expect(owner.scrollTop).toBe(1600);

      act(() => vi.advanceTimersByTime(10_000));
      owner.scrollTop = 0;
      await act(async () => owner.append(block(40)));
      expect(owner.scrollTop).toBe(0);
    });

    it("leaves the reader alone if they scroll first", async () => {
      leaveInLateBlock();
      const { owner } = openPage({ ...LONG, m2: [50] });
      owner.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      owner.scrollTop = 80;
      await loadReport(owner);
      expect(owner.scrollTop).toBe(80);
    });

    it("leaves the reader alone however they scrolled", async () => {
      leaveInLateBlock();
      const { owner } = openPage({ ...LONG, m2: [50] });
      // A scrollbar or find in page gives no wheel, touch or key event.
      owner.scrollTop = 80;
      owner.dispatchEvent(new Event("scroll"));
      await loadReport(owner);
      expect(owner.scrollTop).toBe(80);
    });

    it("keeps the earlier place if the reader leaves before it appears", () => {
      leaveInLateBlock();
      openPage({ ...LONG, m2: [50] }).leave();
      expect(openPage(LONG).owner.scrollTop).toBe(1600);
    });
  });

  it("does not move for messages arriving below a short final message", async () => {
    const { owner, rerender } = openPage({ m1: [900], m2: [100] });
    expect(owner.scrollTop).toBe(400);
    await act(async () => addMessage(owner, "m3", [900]));
    rerender({ ids: ["m1", "m2", "m3"], refreshed: true });
    expect(owner.scrollTop).toBe(400);
  });

  it("neither moves nor remembers where a screen opts out", () => {
    const policy = { revealLatestOnOpen: false };
    const page = openPage(LONG, { policy });
    page.owner.scrollTop = 300;
    page.leave();
    expect(sessionStorage).toHaveLength(0);
    expect(openPage(LONG, { policy }).owner.scrollTop).toBe(0);
  });
});
