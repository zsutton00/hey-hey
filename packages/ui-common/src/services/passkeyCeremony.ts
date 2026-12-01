/**
 * Every WebAuthn ceremony settles. A request nothing answers is aborted at its deadline instead
 * of waiting forever, and in the Hey Hey desktop app a request is refused at once when the app
 * has no Touch ID authenticator, because nothing else there could answer it.
 */

/** Matches the two-minute controller challenge lifetime when the server sets no timeout. */
export const DEFAULT_PASSKEY_TIMEOUT_MS = 120_000;

export type PasskeyCeremonyStage = "create" | "get";

export type PasskeyCeremonyFailure = "cancelled" | "unavailable" | "timed_out";

export type PasskeyCeremonyResult =
  | { kind: "credential"; credential: Credential | null }
  | { kind: "failed"; failure: PasskeyCeremonyFailure };

const inDesktopApp = (): boolean =>
  typeof window !== "undefined" && "heyHeyDesktop" in window;

/** One fixed-shape line the desktop shell persists; it never carries ceremony data. */
const reportToDesktop = (
  stage: PasskeyCeremonyStage,
  outcome: PasskeyCeremonyFailure | "succeeded" | "failed",
  errorName: string,
): void => {
  if (!inDesktopApp()) {
    return;
  }
  const cause = /^(none|[A-Za-z]{1,35}Error)$/.test(errorName)
    ? errorName
    : "UnknownError";
  console.info(`[desktop-passkey] ${stage} ${outcome} ${cause}`);
};

const desktopAuthenticatorMissing = async (): Promise<boolean> => {
  if (!inDesktopApp()) {
    return false;
  }
  const check =
    globalThis.PublicKeyCredential
      ?.isUserVerifyingPlatformAuthenticatorAvailable;
  return typeof check !== "function" || !(await check());
};

export const runPasskeyCeremony = async (
  stage: PasskeyCeremonyStage,
  timeoutMs: number | undefined,
  ceremony: (signal: AbortSignal) => Promise<Credential | null>,
): Promise<PasskeyCeremonyResult> => {
  if (await desktopAuthenticatorMissing()) {
    reportToDesktop(stage, "unavailable", "NotSupportedError");
    return { kind: "failed", failure: "unavailable" };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs ?? DEFAULT_PASSKEY_TIMEOUT_MS);

  try {
    const credential = await ceremony(controller.signal);
    reportToDesktop(stage, "succeeded", "none");
    return { kind: "credential", credential };
  } catch (cause) {
    const name =
      cause instanceof Error || cause instanceof DOMException
        ? cause.name
        : "UnknownError";
    if (timedOut) {
      reportToDesktop(stage, "timed_out", name);
      return { kind: "failed", failure: "timed_out" };
    }
    if (
      cause instanceof DOMException &&
      (cause.name === "NotAllowedError" || cause.name === "AbortError")
    ) {
      reportToDesktop(stage, "cancelled", name);
      return { kind: "failed", failure: "cancelled" };
    }
    reportToDesktop(stage, "failed", name);
    throw cause;
  } finally {
    clearTimeout(timer);
  }
};
