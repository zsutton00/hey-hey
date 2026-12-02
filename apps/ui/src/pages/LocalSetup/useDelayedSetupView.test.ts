import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETUP_FADE_MS } from "../../localSetup/setupFade";
import { useDelayedSetupView, type SetupView } from "./useDelayedSetupView";

describe("useDelayedSetupView", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the outgoing screen until its fade-out has run, then switches", () => {
    const initial: SetupView = "name";
    const { result, rerender } = renderHook(
      ({ actual }: { actual: SetupView }) => useDelayedSetupView(actual, true),
      { initialProps: { actual: initial } },
    );

    rerender({ actual: "passkey" });
    expect(result.current).toEqual({ view: "name", fadingOut: true });

    act(() => {
      vi.advanceTimersByTime(SETUP_FADE_MS - 1);
    });
    expect(result.current).toEqual({ view: "name", fadingOut: true });

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toEqual({ view: "passkey", fadingOut: false });
  });

  it("switches at once when motion is off", () => {
    const initial: SetupView = "name";
    const { result, rerender } = renderHook(
      ({ actual }: { actual: SetupView }) => useDelayedSetupView(actual, false),
      { initialProps: { actual: initial } },
    );

    rerender({ actual: "passkey" });
    expect(result.current).toEqual({ view: "passkey", fadingOut: false });
  });

  it("cuts to and from screens outside the fade", () => {
    const initial: SetupView = "name";
    const { result, rerender } = renderHook(
      ({ actual }: { actual: SetupView }) => useDelayedSetupView(actual, true),
      { initialProps: { actual: initial } },
    );

    rerender({ actual: "error" });
    expect(result.current).toEqual({ view: "error", fadingOut: false });
  });
});
