import {
  landingPageCopy,
  landingHeroViews,
  type LandingHeroView,
} from "../../components/Homepage/landingPageCopy";
import {
  fetchDemoSandboxAvailable,
  landingCtaByState,
} from "../../components/Homepage/landingPageCta";
import { landingMoleculeMarkup } from "../../components/Homepage/landingHeroMolecule";
import { getLandingDownloads } from "../../components/Homepage/landingDownloads";
import "../../components/Homepage/landingHero.css";
import "./landing.css";
import { startLandingAnalytics } from "./landingAnalytics";
import { hasSignedInBefore, wasSignedIn } from "./signInMemory";

// Copy is shared with the in-app home page; no application runtime is imported.
const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );

type LandingEntry = (typeof landingCtaByState)["signed-out"][
  "primary" | "demo" | "secondary"];

const entryCard = (
  entry: LandingEntry,
  title = escapeHtml(entry.label),
  attribute = "",
) => `
  <a ${attribute} class="landing-entry__card" href="${entry.path}">
    <svg class="landing-entry__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${entry.iconPath}" /></svg>
    <span class="landing-entry__title">${title}</span>
    <span class="landing-entry__text">${escapeHtml(entry.description)}</span>
    <span class="landing-entry__go" aria-hidden="true">→</span>
  </a>`;

const downloads = () => {
  const { platforms, comingSoon } = getLandingDownloads();
  const { iconPath } = landingPageCopy.hero.download;
  if (platforms.length === 0) return "";
  const buttons = platforms.map(
    ({ url, label, requirements, preferred }) => `
      <a class="landing-download__button"${preferred ? ' data-preferred="true"' : ""} href="${escapeHtml(url)}" download>
        <svg class="landing-download__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${iconPath}" /></svg>
        <span>
          <span class="landing-download__label">${escapeHtml(label)}</span>
          <span class="landing-download__meta">${escapeHtml(requirements)}</span>
        </span>
      </a>`,
  );
  return `
    <div class="landing-download">
      <div class="landing-download__platforms">${buttons.join("")}</div>
      <p class="landing-download__soon">${escapeHtml(comingSoon)}</p>
    </div>`;
};

// Both titles are drawn so that one can fade into the other.
const returningTitle = () => `
  <span aria-hidden="false">${escapeHtml(landingCtaByState["signed-out"].secondary.label)}</span>
  <span aria-hidden="true">${escapeHtml(landingCtaByState.authenticated.primary.label)}</span>`;

// A confirmed session turns the returning card and the signup button into the
// way to the visitor's projects, without replacing either.
const showProjectEntry = (root: HTMLElement) => {
  const { path } = landingCtaByState.authenticated.primary;
  const card = root.querySelector<HTMLAnchorElement>("[data-returning]")!;
  card.href = path;
  const [signIn, projects] = card.querySelectorAll(
    ".landing-entry__title > span",
  );
  signIn.setAttribute("aria-hidden", "true");
  projects.setAttribute("aria-hidden", "false");
  const betaAction = root.querySelector<HTMLAnchorElement>(".landing-beta a")!;
  betaAction.href = path;
  betaAction.textContent = landingPageCopy.beta.authenticatedAction;
};

export function mountLanding(root: HTMLElement) {
  const { helpLink, blogLink, sourceLink, hero, capabilities, beta } =
    landingPageCopy;
  const cta = landingCtaByState["signed-out"];
  root.innerHTML = `
    <main class="landing" data-testid="landing-page">
      <section class="landing-hero landing-hero-surface" data-testid="landing-hero">
        <div class="landing-molecule" aria-hidden="true">${landingMoleculeMarkup}</div>
        <nav class="landing-top-links" aria-label="Hey Hey resources">
          <a class="landing-top-link" href="${helpLink.href}">${escapeHtml(helpLink.label)}</a>
          <a class="landing-top-link" href="${blogLink.href}">${escapeHtml(blogLink.label)}</a>
          <a class="landing-top-link" href="${sourceLink.href}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${sourceLink.iconPath}"/></svg>
            ${escapeHtml(sourceLink.label)}
          </a>
        </nav>
        <div class="landing-container">
          <h1 class="landing-brand"><span>H</span>ey <span>H</span>ey</h1>
          <h2>${escapeHtml(hero.title)}</h2>
          <p class="landing-description">${escapeHtml(hero.description)}</p>
          <nav class="landing-entry" aria-label="${escapeHtml(hero.entryLabel)}">
            ${entryCard(cta.primary, undefined, "data-join")}
            <span data-demo-entry class="landing-entry__card landing-entry__card--pending" aria-hidden="true"></span>
            ${entryCard(cta.secondary, returningTitle(), "data-returning")}
          </nav>
          ${downloads()}
          <section class="landing-videos" aria-label="Hey Hey product videos">
            <div class="landing-video-phase">
              <div class="landing-media"></div>
              <div class="landing-video-caption">
                <div><h3></h3><div class="landing-video-body"></div></div>
                <div class="landing-video-buttons" role="group" aria-label="Choose product video">
                  ${landingHeroViews.map((_, index) => `<button type="button" aria-label="Show product video ${index + 1}" aria-pressed="${index === 0}"></button>`).join("")}
                </div>
              </div>
            </div>
          </section>
        </div>
      </section>
      <section class="landing-capabilities" aria-labelledby="landing-why-title">
        <div class="landing-container">
          <h2 id="landing-why-title">Why Hey Hey</h2>
          <ul>${capabilities.map((capability) => `<li><span aria-hidden="true">☷</span><div><h3>${escapeHtml(capability.title)}</h3><p>${escapeHtml(capability.description)}</p></div></li>`).join("")}</ul>
        </div>
      </section>
      <section class="landing-beta" data-testid="landing-beta-cta">
        <h2>${escapeHtml(beta.title)}</h2>
        <p>${escapeHtml(beta.description)}</p>
        <a class="landing-button" href="${cta.primary.path}">${escapeHtml(beta.action)}</a>
      </section>
    </main>
    <footer class="landing-footer" aria-label="Legal disclosures">
      <span>Hey Hey beta</span>
      <nav aria-label="Legal disclosures"><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/security">Security</a></nav>
    </footer>`;

  const stopAnalytics = startLandingAnalytics(root);

  let unmounted = false;
  void fetchDemoSandboxAvailable().then((available) => {
    if (unmounted) return;
    const placeholder = root.querySelector("[data-demo-entry]")!;
    if (available) placeholder.outerHTML = entryCard(cta.demo);
    else placeholder.remove();
  });

  // Two frames, so the cards are painted without a highlight before it fades in.
  const highlighted = hasSignedInBefore() ? "[data-returning]" : "[data-join]";
  let highlightFrame = requestAnimationFrame(() => {
    highlightFrame = requestAnimationFrame(() => {
      root
        .querySelector(highlighted)!
        .classList.add("landing-entry__card--highlighted");
    });
  });

  // Only returning users load the session check, after the page is drawn.
  if (wasSignedIn()) {
    void import("./restoreBrowserSession")
      .then(({ restoreBrowserSession }) => restoreBrowserSession())
      .then(() => {
        if (!unmounted) showProjectEntry(root);
      })
      .catch((error: unknown) => {
        console.warn("Landing page is showing the signed-out actions.", error);
      });
  }

  const container = root.querySelector<HTMLElement>(".landing-videos")!;
  const phase = container.querySelector<HTMLElement>(".landing-video-phase")!;
  const media = container.querySelector<HTMLElement>(".landing-media")!;
  const title = container.querySelector("h3")!;
  const body = container.querySelector(".landing-video-body")!;
  const buttons = [...container.querySelectorAll("button")];
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const mobile = window.matchMedia("(max-width: 599.95px)");
  let activeIndex = 0;
  let hovered = false;
  let focused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let transitioning = false;

  const updatePlayback = () => {
    const video = media.querySelector("video");
    if (!video) return;
    if (hovered || focused || document.hidden) video.pause();
    else
      void video.play()?.catch(() => {
        // Provide native controls if the browser blocks autoplay.
        video.controls = true;
      });
  };

  const renderVideo = () => {
    const view: LandingHeroView = landingHeroViews[activeIndex];
    const visual =
      mobile.matches && view.visual.mobile ? view.visual.mobile : view.visual;
    const paragraphs =
      mobile.matches && view.mobileBody ? view.mobileBody : view.body;
    media.style.aspectRatio = visual.aspectRatio ?? "4 / 3";
    title.textContent = view.title;
    title.style.color = ["#fff", "rgb(8, 126, 139)", "#90caf9"][activeIndex];
    body.innerHTML = paragraphs
      .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
      .join("");
    buttons.forEach((button, index) =>
      button.setAttribute("aria-pressed", String(index === activeIndex)),
    );
    if (reducedMotion.matches) {
      const poster = document.createElement("img");
      poster.src = visual.posterSrc;
      poster.alt = visual.alt;
      media.replaceChildren(poster);
      return;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.poster = visual.posterSrc;
    video.setAttribute("aria-label", visual.alt);
    for (const [src, type] of [
      [visual.webmSrc, "video/webm"],
      [visual.mp4Src, "video/mp4"],
    ]) {
      if (!src) continue;
      const source = document.createElement("source");
      source.src = src;
      source.type = type!;
      video.append(source);
    }
    video.addEventListener("ended", () => {
      timer = setTimeout(
        () => selectVideo((activeIndex + 1) % landingHeroViews.length),
        activeIndex === 0 ? 750 : 0,
      );
    });
    media.replaceChildren(video);
    updatePlayback();
  };

  const selectVideo = (index: number) => {
    if (transitioning || activeIndex === index) return;
    clearTimeout(timer);
    if (reducedMotion.matches) {
      activeIndex = index;
      renderVideo();
      return;
    }
    transitioning = true;
    phase.classList.add("is-fading");
    timer = setTimeout(() => {
      activeIndex = index;
      renderVideo();
      phase.classList.remove("is-fading");
      timer = setTimeout(() => {
        transitioning = false;
      }, 400);
    }, 800);
  };
  buttons.forEach((button, index) =>
    button.addEventListener("click", () => selectVideo(index)),
  );
  container.addEventListener("mouseenter", () => {
    hovered = true;
    updatePlayback();
  });
  container.addEventListener("mouseleave", () => {
    hovered = false;
    updatePlayback();
  });
  container.addEventListener("focusin", () => {
    focused = true;
    updatePlayback();
  });
  container.addEventListener("focusout", (event) => {
    focused = container.contains(event.relatedTarget as Node | null);
    updatePlayback();
  });
  const resetVideo = () => {
    clearTimeout(timer);
    transitioning = false;
    phase.classList.remove("is-fading");
    renderVideo();
  };
  mobile.addEventListener("change", resetVideo);
  reducedMotion.addEventListener("change", resetVideo);
  document.addEventListener("visibilitychange", updatePlayback);
  renderVideo();

  return () => {
    unmounted = true;
    cancelAnimationFrame(highlightFrame);
    stopAnalytics();
    clearTimeout(timer);
    mobile.removeEventListener("change", resetVideo);
    reducedMotion.removeEventListener("change", resetVideo);
    document.removeEventListener("visibilitychange", updatePlayback);
    media.querySelector("video")?.pause();
    root.replaceChildren();
  };
}
