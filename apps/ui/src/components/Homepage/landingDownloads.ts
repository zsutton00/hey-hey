import { landingPageCopy } from "./landingPageCopy";
import {
  getMacDownloadUrl,
  getWindowsDownloadUrl,
} from "./landingRuntimeConfig";

/** The desktop apps this deployment has published, for both landing renderers. */
export function getLandingDownloads() {
  const { mac, windows, comingSoon } = landingPageCopy.hero.download;
  const macUrl = getMacDownloadUrl();
  const windowsUrl = getWindowsDownloadUrl();

  return {
    platforms: [
      ...(macUrl ? [{ ...mac, url: macUrl }] : []),
      ...(windowsUrl ? [{ ...windows, url: windowsUrl }] : []),
    ],
    comingSoon: windowsUrl ? comingSoon.linux : comingSoon.windowsAndLinux,
  };
}
