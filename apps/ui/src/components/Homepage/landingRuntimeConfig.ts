// The standalone landing page cannot use the application runtime, so it and the
// in-app home page read the few public settings they share from here.
interface LandingRuntimeConfig {
  apiUrl?: string;
  deployment?: string;
  goatCounterEndpoint?: string;
  macDownloadUrl?: string;
}

export const readLandingRuntimeConfig = (): LandingRuntimeConfig =>
  (
    window as typeof window & {
      __HEY_HEY_RUNTIME_CONFIG__?: LandingRuntimeConfig;
    }
  ).__HEY_HEY_RUNTIME_CONFIG__ ?? {};

/** Local and desktop installs never show the hosted landing page. */
export const isLocalDeployment = (): boolean =>
  (readLandingRuntimeConfig().deployment || import.meta.env.VITE_DEPLOYMENT) ===
  "local";

/**
 * Where the signed Apple Silicon `.dmg` is published, set per deployment with
 * `VITE_MAC_DOWNLOAD_URL`. `null` until then, which hides the download.
 */
export function getMacDownloadUrl(): string | null {
  const value = (
    readLandingRuntimeConfig().macDownloadUrl ||
    import.meta.env.VITE_MAC_DOWNLOAD_URL
  )?.trim();
  if (!value) {
    return null;
  }

  if (!/^https:\/\/[^/\s]+\/\S*$/i.test(value)) {
    console.warn(
      "Mac download hidden: VITE_MAC_DOWNLOAD_URL is not an absolute https URL to a file.",
    );
    return null;
  }

  return value;
}
