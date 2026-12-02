import type { CSSProperties } from "react";

/**
 * Length of each half of a local setup fade: the outgoing screen's content
 * fades out, then the next screen's content fades in.
 */
export const SETUP_FADE_MS = 200;

/** Read by setupFade.css, so the fade length is set in this one place. */
export const setupFadeStyle: CSSProperties & Record<`--${string}`, string> = {
  "--setup-fade-ms": `${SETUP_FADE_MS}ms`,
};
