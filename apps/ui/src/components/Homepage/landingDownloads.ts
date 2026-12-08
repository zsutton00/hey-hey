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
  const { platform, maxTouchPoints } = navigator;
  // iPadOS can report MacIntel when requesting a desktop site.
  const preferMac = platform.startsWith("Mac") && maxTouchPoints <= 1;
  const preferWindows = platform.startsWith("Win");

  return {
    platforms: [
      ...(macUrl ? [{ ...mac, url: macUrl, preferred: preferMac }] : []),
      ...(windowsUrl
        ? [{ ...windows, url: windowsUrl, preferred: preferWindows }]
        : []),
    ],
    comingSoon: windowsUrl ? comingSoon.linux : comingSoon.windowsAndLinux,
  };
}
