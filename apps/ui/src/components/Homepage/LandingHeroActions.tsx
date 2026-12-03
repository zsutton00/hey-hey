import type { MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { landingPageCopy } from "./landingPageCopy";
import { landingCtaByState } from "./landingPageCta";
import { getMacDownloadUrl } from "./landingRuntimeConfig";

export const LandingEntryCards = ({
  demoAvailable,
}: {
  demoAvailable: boolean;
}) => {
  const navigate = useNavigate();
  const { primary, demo, secondary } = landingCtaByState["signed-out"];
  const entries = [primary, ...(demoAvailable ? [demo] : []), secondary];

  // Modified clicks keep the browser's own open-in-new-tab behavior.
  const open = (event: MouseEvent, path: string) => {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      navigate(path);
    }
  };

  return (
    <nav className="landing-entry" aria-label={landingPageCopy.hero.entryLabel}>
      {entries.map((entry) => (
        <a
          key={entry.path}
          className={
            entry === primary
              ? "landing-entry__card landing-entry__card--primary"
              : "landing-entry__card"
          }
          href={entry.path}
          onClick={(event) => open(event, entry.path)}
        >
          <svg
            className="landing-entry__icon"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d={entry.iconPath} />
          </svg>
          <span className="landing-entry__title">{entry.label}</span>
          <span className="landing-entry__text">{entry.description}</span>
          <span className="landing-entry__go" aria-hidden="true">
            →
          </span>
        </a>
      ))}
    </nav>
  );
};

export const LandingMacDownload = () => {
  const url = getMacDownloadUrl();
  const { download } = landingPageCopy.hero;
  if (!url) {
    return null;
  }

  return (
    <div className="landing-download">
      <a className="landing-download__button" href={url} download>
        <svg
          className="landing-download__icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d={download.iconPath} />
        </svg>
        <span>
          <span className="landing-download__label">{download.label}</span>
          <span className="landing-download__meta">
            {download.requirements}
          </span>
        </span>
      </a>
      <p className="landing-download__soon">{download.comingSoon}</p>
    </div>
  );
};
