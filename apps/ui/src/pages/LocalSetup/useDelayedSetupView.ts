import { useEffect, useState } from "react";
import { SETUP_FADE_MS } from "../../localSetup/setupFade";

/** The screens local setup shows, in the order a person meets them. */
export type SetupView = "opening" | "error" | "name" | "passkey" | "connecting";

const FADING_VIEWS: ReadonlySet<SetupView> = new Set<SetupView>([
  "name",
  "passkey",
  "connecting",
]);

/** Opening and error screens are cut to and from, as they always were. */
export const isFadingView = (view: SetupView): boolean =>
  FADING_VIEWS.has(view);

/**
 * Keeps the outgoing screen on show while it fades out, then switches to the
 * incoming one. Only a move between two fading screens is held, and only when
 * `animate` is on; every other change switches at once.
 */
export function useDelayedSetupView(
  actual: SetupView,
  animate: boolean,
): { view: SetupView; fadingOut: boolean } {
  const [shown, setShown] = useState(actual);
  const fadingOut =
    animate && shown !== actual && isFadingView(shown) && isFadingView(actual);

  useEffect(() => {
    if (!fadingOut) {
      setShown(actual);
      return;
    }

    const timer = window.setTimeout(() => setShown(actual), SETUP_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [actual, fadingOut]);

  return fadingOut ? { view: shown, fadingOut } : { view: actual, fadingOut };
}
