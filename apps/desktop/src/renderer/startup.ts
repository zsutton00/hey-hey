import { SPLASH_DURATION_MS, SPLASH_TIMEOUT_MS } from '../splash-gate.ts';
import type { StartupApi, StartupDetails } from '../startup-bridge.ts';
import { formatElapsed, type StartupStep, type StartupView } from '../startup-view.ts';

declare global {
  interface Window {
    heyheyStartup: StartupApi;
  }
}

const STATUS_TEXT: Record<StartupStep['status'], string> = {
  complete: 'Complete',
  current: 'In progress',
  waiting: 'Waiting',
  failed: 'Failed',
};

const MARKER_TEXT: Record<StartupStep['status'], string> = {
  complete: '✓',
  current: '',
  waiting: '',
  failed: '!',
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof type)) {
    throw new Error(`Startup window is missing #${id}.`);
  }
  return node;
}

const api = window.heyheyStartup;
const heading = byId('heading', HTMLHeadingElement);
const stepList = byId('steps', HTMLOListElement);
const details = byId('details', HTMLElement);
const retry = byId('retry', HTMLButtonElement);
const cleanUp = byId('clean-up', HTMLButtonElement);
const showDetails = byId('startup-details', HTMLButtonElement);
const splash = byId('splash', HTMLElement);
const progress = byId('progress', HTMLElement);
const windowTitle = byId('window-title', HTMLElement);
let playback: ReturnType<typeof setTimeout> | undefined;
let watchdog: ReturnType<typeof setTimeout> | undefined;
let detailsOpen = false;
let latest: StartupView | null = null;
let detailsRequest = 0;
let runningSince: number | undefined;
let elapsedTimer: ReturnType<typeof setInterval> | undefined;

function elapsedText(startedAt: number): string {
  return `Elapsed ${formatElapsed(Date.now() - startedAt)}`;
}

/** Moves only the running row's elapsed text, so the live list is not rebuilt every second. */
function tickElapsed(): void {
  const node = stepList.querySelector<HTMLElement>('.step-elapsed');
  if (node && runningSince !== undefined) {
    node.textContent = elapsedText(runningSince);
  }
}

function followRunningStep(startedAt: number | undefined): void {
  runningSince = startedAt;
  if (startedAt === undefined) {
    clearInterval(elapsedTimer);
    elapsedTimer = undefined;
    return;
  }
  elapsedTimer ??= setInterval(tickElapsed, 1_000);
}

function renderSteps(view: StartupView): void {
  stepList.replaceChildren(
    ...view.steps.map((step) => {
      const item = element('li', 'step');
      item.dataset['testid'] = `${step.id}-step`;
      item.dataset['status'] = step.status;
      const marker = element('span', 'step-marker', MARKER_TEXT[step.status]);
      marker.setAttribute('aria-hidden', 'true');
      item.append(
        marker,
        element('span', 'step-label', step.label),
        element('span', 'step-status', STATUS_TEXT[step.status]),
      );
      const note =
        step.id === 'model' && step.status === 'current' && view.progress
          ? `${step.note ?? ''} · ${view.progress}`
          : step.note;
      if (note) {
        item.append(element('span', 'step-note', note));
      }
      if (step.startedAt !== undefined) {
        const elapsed = element('span', 'step-elapsed', elapsedText(step.startedAt));
        // Hidden from assistive technology: announcing every tick would drown the step changes.
        elapsed.setAttribute('aria-hidden', 'true');
        item.append(elapsed);
      }
      return item;
    }),
  );
}

function row(list: HTMLDListElement, term: string, value: string): void {
  list.append(element('dt', undefined, term), element('dd', undefined, value));
}

async function copyPrompt(status: HTMLElement): Promise<void> {
  status.textContent = await api.copyPrompt();
}

function renderDetails(shown: StartupDetails): void {
  const failure = shown.view.failure;
  if (!failure) {
    const facts = element('dl');
    if (shown.view.stage) {
      row(facts, 'Current activity', shown.view.stage);
    }
    if (shown.view.progress) {
      row(facts, 'Download', shown.view.progress);
    }
    details.replaceChildren(facts);
    return;
  }

  const facts = element('dl');
  row(facts, 'What failed', failure.message);
  row(facts, 'Cause', failure.code);
  row(facts, 'Attempt', `${failure.attemptId} (attempt ${String(failure.attempt)} this launch)`);
  row(
    facts,
    'Saved evidence',
    failure.evidenceSaved
      ? failure.journalPath
      : `Not fully saved. Intended location: ${failure.journalPath}`,
  );
  const children: HTMLElement[] = [facts];

  if (shown.prompt) {
    const status = element('p');
    const copy = element('button', undefined, 'Copy troubleshooting prompt');
    copy.type = 'button';
    copy.addEventListener('click', () => void copyPrompt(status));
    const saved = shown.prompt.savedPath
      ? `Also saved to ${shown.prompt.savedPath}.`
      : `It could not be saved (${shown.prompt.saveFailure ?? 'unknown reason'}); select the text below.`;
    children.push(
      element(
        'p',
        undefined,
        'Retrying did not fix this. Paste this prompt into your coding agent (Claude Code, Codex, ...) and it will work through the saved evidence with you. Nothing is sent anywhere automatically.',
      ),
      element('p', undefined, saved),
      copy,
      status,
      element('pre', 'prompt', shown.prompt.text),
    );
  }
  details.replaceChildren(...children);
}

function showProgress(): void {
  clearTimeout(playback);
  clearTimeout(watchdog);
  splash.hidden = true;
  progress.hidden = false;
  windowTitle.hidden = false;
}

function setDetailsOpen(open: boolean): void {
  detailsOpen = open;
  details.hidden = !open;
  showDetails.setAttribute('aria-expanded', String(open));
  showDetails.textContent = open ? 'Hide startup details' : 'View startup details';
}

function render(view: StartupView): void {
  const newFailure = view.failure && latest?.failure?.attemptId !== view.failure.attemptId;
  latest = view;
  if (newFailure || (view.failure && !splash.hidden)) {
    showProgress();
    setDetailsOpen(true);
    renderDetails({ view, prompt: null });
  }
  heading.textContent = view.heading;
  renderSteps(view);
  followRunningStep(view.steps.find((step) => step.startedAt !== undefined)?.startedAt);
  retry.hidden = view.failure === null;
  cleanUp.hidden = !view.failure?.canCleanUp;
  if (detailsOpen) {
    if (view.failure) {
      void refreshDetails();
    } else {
      detailsRequest++;
      renderDetails({ view, prompt: null });
    }
  }
}

async function refreshDetails(): Promise<void> {
  const request = ++detailsRequest;
  const shown = await api.showDetails();
  if (detailsOpen && request === detailsRequest) {
    renderDetails(shown);
  }
}

api.onView(render);
if (new URLSearchParams(location.search).has('splash')) {
  const coffee = byId('coffee', HTMLImageElement);
  splash.hidden = false;
  watchdog = setTimeout(showProgress, SPLASH_TIMEOUT_MS);
  coffee.addEventListener(
    'load',
    () => {
      playback = setTimeout(() => {
        clearTimeout(watchdog);
        if (!latest?.ready) {
          showProgress();
        }
        void api.splashFinished();
      }, SPLASH_DURATION_MS);
    },
    { once: true },
  );
  coffee.addEventListener(
    'error',
    () => {
      showProgress();
      void api.splashUnavailable();
    },
    { once: true },
  );
  coffee.src = 'coffee.gif';
} else {
  showProgress();
}
retry.addEventListener('click', () => void api.retry());
cleanUp.addEventListener('click', () => void api.cleanUpAndRetry());
showDetails.addEventListener('click', async () => {
  setDetailsOpen(!detailsOpen);
  if (detailsOpen) {
    if (latest && !latest.failure) {
      renderDetails({ view: latest, prompt: null });
    } else {
      await refreshDetails();
    }
  } else {
    detailsRequest++;
  }
});
