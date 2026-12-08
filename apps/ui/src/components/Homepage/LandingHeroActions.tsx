import type { MouseEvent, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { landingPageCopy } from "./landingPageCopy";
import { landingCtaByState } from "./landingPageCta";
import { getLandingDownloads } from "./landingDownloads";

export const LandingEntryCards = ({
  demoAvailable,
  signedIn,
  highlight,
}: {
  /** `null` until the API has answered. */
  demoAvailable: boolean | null;
  signedIn: boolean;
  /** `null` until the cards have been drawn. */
  highlight: "join" | "returning" | null;
}) => {
  const navigate = useNavigate();
  const { primary, demo, secondary } = landingCtaByState["signed-out"];
  const projects = landingCtaByState.authenticated.primary;

  // Modified clicks keep the browser's own open-in-new-tab behavior.
  const open = (event: MouseEvent, path: string) => {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      navigate(path);
    }
  };

  const card = (
    entry: { iconPath: string; description: string },
    path: string,
    title: ReactNode,
    highlighted = false,
  ) => (
    <a
      className={
        highlighted
          ? "landing-entry__card landing-entry__card--highlighted"
          : "landing-entry__card"
      }
      href={path}
      onClick={(event) => open(event, path)}
    >
      <svg
        className="landing-entry__icon"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d={entry.iconPath} />
      </svg>
      <span className="landing-entry__title">{title}</span>
      <span className="landing-entry__text">{entry.description}</span>
      <span className="landing-entry__go" aria-hidden="true">
        →
      </span>
    </a>
  );

  return (
    <nav className="landing-entry" aria-label={landingPageCopy.hero.entryLabel}>
      {card(primary, primary.path, primary.label, highlight === "join")}
      {demoAvailable === null && (
        <span
          className="landing-entry__card landing-entry__card--pending"
          aria-hidden="true"
        />
      )}
      {demoAvailable && card(demo, demo.path, demo.label)}
      {card(
        secondary,
        signedIn ? projects.path : secondary.path,
        // Both titles are drawn so that one can fade into the other.
        <>
          <span aria-hidden={signedIn}>{secondary.label}</span>
          <span aria-hidden={!signedIn}>{projects.label}</span>
        </>,
        highlight === "returning",
      )}
    </nav>
  );
};

export const LandingDownloads = () => {
  const { platforms, comingSoon } = getLandingDownloads();
  const { iconPath } = landingPageCopy.hero.download;
  if (platforms.length === 0) {
    return null;
  }

  return (
    <div className="landing-download">
      <div className="landing-download__platforms">
        {platforms.map(({ url, label, requirements, preferred }) => (
          <a
            key={label}
            className="landing-download__button"
            data-preferred={preferred || undefined}
            href={url}
            download
          >
            <svg
              className="landing-download__icon"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path d={iconPath} />
            </svg>
            <span>
              <span className="landing-download__label">{label}</span>
              <span className="landing-download__meta">{requirements}</span>
            </span>
          </a>
        ))}
      </div>
      <p className="landing-download__soon">{comingSoon}</p>
    </div>
  );
};
