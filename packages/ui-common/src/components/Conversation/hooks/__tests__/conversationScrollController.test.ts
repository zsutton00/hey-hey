import { describe, expect, it, vi } from "vitest";
import { navigateToConversationTarget } from "../conversationScrollController";

describe("explicit conversation moves", () => {
  it("moves only the declared owner below its border and pinned bars", () => {
    const outer = document.createElement("div");
    const owner = document.createElement("div");
    const target = document.createElement("div");
    outer.append(owner);
    owner.append(target);
    const outerScroll = vi.fn();
    outer.scrollTo = outerScroll;
    owner.scrollTo = vi.fn();
    owner.scrollTop = 100;
    Object.defineProperties(owner, {
      clientTop: { value: 2 },
      scrollHeight: { value: 1800 },
    });
    vi.spyOn(owner, "getBoundingClientRect").mockReturnValue({
      top: 30,
    } as DOMRect);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({
      top: 280,
    } as DOMRect);
    navigateToConversationTarget(owner, target);
    expect(owner.scrollTo).toHaveBeenCalledWith({
      top: 348,
      behavior: "smooth",
    });
    navigateToConversationTarget(owner, target, {
      coveredTop: 48,
      offset: 20,
      behavior: "instant",
    });
    expect(owner.scrollTo).toHaveBeenLastCalledWith({
      top: 320,
      behavior: "instant",
    });
    expect(outerScroll).not.toHaveBeenCalled();
    expect(owner.style.overflowAnchor).toBe("");
    navigateToConversationTarget(owner, outer);
    expect(owner.scrollTo).toHaveBeenCalledTimes(2);
  });
});
