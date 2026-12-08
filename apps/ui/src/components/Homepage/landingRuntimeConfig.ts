// The standalone landing page cannot use the application runtime, so it and the
// in-app home page read the few public settings they share from here.
interface LandingRuntimeConfig {
  apiUrl?: string;
  deployment?: string;
  goatCounterEndpoint?: string;
  macDownloadUrl?: string;
  windowsDownloadUrl?: string;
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

const publishedFileUrl = (
  value: string | undefined,
  setting: string,
): string | null => {
  const url = value?.trim();
  if (!url) {
    return null;
  }

  if (!/^https:\/\/[^/\s]+\/\S*$/i.test(url)) {
    console.warn(
      `Download hidden: ${setting} is not an absolute https URL to a file.`,
    );
    return null;
  }

  return url;
};

/**
 * Where the signed Apple Silicon `.dmg` is published, set per deployment with
 * `VITE_MAC_DOWNLOAD_URL`. `null` until then, which hides the download.
 */
export const getMacDownloadUrl = (): string | null =>
  publishedFileUrl(
    readLandingRuntimeConfig().macDownloadUrl ||
      import.meta.env.VITE_MAC_DOWNLOAD_URL,
    "VITE_MAC_DOWNLOAD_URL",
  );

/**
 * Where the signed Windows 11 x64 `.exe` is published, set per deployment with
 * `VITE_WINDOWS_DOWNLOAD_URL`. `null` until then, which hides the download.
 */
export const getWindowsDownloadUrl = (): string | null =>
  publishedFileUrl(
    readLandingRuntimeConfig().windowsDownloadUrl ||
      import.meta.env.VITE_WINDOWS_DOWNLOAD_URL,
    "VITE_WINDOWS_DOWNLOAD_URL",
  );
