import { SPLASH_DURATION_MS, SPLASH_TIMEOUT_MS } from '../splash-gate.ts';
import type { StartupApi, StartupDetails } from '../startup-bridge.ts';
import type { StartupStep, StartupView, StepId } from '../startup-view.ts';

declare global {
  interface Window {
    heyheyStartup: StartupApi;
  }
}

/** Time for the bar to cover about 60% of a step that reports no amount. */
const STEP_PACE_MS = 15_000;
const BAR_TICK_MS = 200;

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
const bar = byId('bar', HTMLProgressElement);
const details = byId('details', HTMLElement);
const actions = byId('actions', HTMLElement);
const retry = byId('retry', HTMLButtonElement);
const cleanUp = byId('clean-up', HTMLButtonElement);
const splash = byId('splash', HTMLElement);
const progress = byId('progress', HTMLElement);
const windowTitle = byId('window-title', HTMLElement);
let playback: ReturnType<typeof setTimeout> | undefined;
let watchdog: ReturnType<typeof setTimeout> | undefined;
let latest: StartupView | null = null;
let detailsRequest = 0;
let runningStep: StepId | null = null;
let runningSince = 0;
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
      return item;
    }),
  );
}

/** How far into its own share of the bar the running step has got, from 0 to 1. */
function stepFraction(view: StartupView, stepId: StepId): number {
  if (stepId === 'model' && view.downloadFraction !== null) {
    return Math.min(view.downloadFraction, 1);
  }
  // No step but the download reports an amount, so keep moving, ever slower, short of the end.
  const elapsed = Date.now() - runningSince;
  return 0.95 * (1 - Math.exp(-elapsed / STEP_PACE_MS));
}

/** Completed steps plus the running step's share. It never moves backwards within an attempt. */
function renderBar(view: StartupView): void {
  const completed = view.steps.filter((step) => step.status === 'complete').length;
  const current = view.steps.find((step) => step.status === 'current');
  if (current && current.id !== runningStep) {
    runningStep = current.id;
    runningSince = Date.now();
  }
  const fraction = current ? stepFraction(view, current.id) : 0;
  bar.value = Math.max(bar.value, (completed + fraction) / view.steps.length);
  bar.setAttribute(
    'aria-valuetext',
    `${String(completed)} of ${String(view.steps.length)} steps complete`,
  );
}

function resetBar(): void {
  bar.value = 0;
  runningStep = null;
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

function render(view: StartupView): void {
  const newFailure = view.failure && latest?.failure?.attemptId !== view.failure.attemptId;
  if (latest?.failure && !view.failure) {
    resetBar();
  }
  latest = view;
  if (newFailure || (view.failure && !splash.hidden)) {
    showProgress();
    renderDetails({ view, prompt: null });
  }
  heading.textContent = view.heading;
  renderSteps(view);
  renderBar(view);
  bar.toggleAttribute('data-running', !view.failure && !view.ready);
  details.hidden = view.failure === null;
  actions.hidden = view.failure === null;
  cleanUp.hidden = !view.failure?.canCleanUp;
  if (view.failure) {
    void refreshDetails();
  } else {
    detailsRequest++;
  }
}

async function refreshDetails(): Promise<void> {
  const request = ++detailsRequest;
  const shown = await api.showDetails();
  if (request === detailsRequest) {
    renderDetails(shown);
  }
}

api.onView(render);
setInterval(() => {
  if (latest && !latest.failure && !latest.ready) {
    renderBar(latest);
  }
}, BAR_TICK_MS);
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
