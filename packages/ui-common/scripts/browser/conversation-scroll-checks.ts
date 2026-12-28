const nextLayout = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
function element(selector: string): HTMLElement {
  const result = document.querySelector<HTMLElement>(selector);
  if (!result) throw new Error(`Missing fixture element: ${selector}`);
  return result;
}
function visibleLine(owner: HTMLElement): HTMLElement {
  const top = owner.getBoundingClientRect().top;
  const line = Array.from(owner.querySelectorAll<HTMLElement>("p")).find(
    (candidate) => {
      const rect = candidate.getBoundingClientRect();
      return rect.top > top + 50 && rect.bottom < top + owner.clientHeight;
    },
  );
  if (!line) throw new Error("No reading line in fixture viewport");
  return line;
}
async function checkChanges(owner: HTMLElement) {
  element("#approve").click();
  owner.scrollTop = 2200;
  await nextLayout();
  const line = visibleLine(owner);
  const before = line.getBoundingClientRect().top;
  const drift: Record<string, number> = {};
  for (const operation of ["hydrate", "prepend", "approve"]) {
    element(`#${operation}`).click();
    await nextLayout();
    drift[operation] = line.getBoundingClientRect().top - before;
  }
  return drift;
}
async function checkSimulatedMomentum(owner: HTMLElement) {
  element("#approve").click();
  owner.scrollTop = 2200;
  await nextLayout();
  const line = visibleLine(owner);
  const before = line.getBoundingClientRect().top;
  let intended = 0;
  let maxDrift = 0;
  for (let index = 0; index < 10; index++) {
    const delta = Math.max(2, 24 - index * 2);
    owner.scrollTop -= delta;
    intended += delta;
    if (index === 3) element("#hydrate").click();
    await nextLayout();
    maxDrift = Math.max(
      maxDrift,
      Math.abs(line.getBoundingClientRect().top - before - intended),
    );
  }
  return maxDrift;
}
/** A shared-hook fixture, not an authenticated-page or physical-trackpad test. */
export async function runNativeScrollChecks() {
  const owner = element("#owner");
  if (element("#timeline").dataset.ready !== "true")
    throw new Error("Initial reveal is still pending");
  const changes = await checkChanges(owner);
  const simulatedMomentumMaxDrift = await checkSimulatedMomentum(owner);
  const maxDrift = Math.max(
    ...Object.values(changes).map(Math.abs),
    simulatedMomentumMaxDrift,
  );
  const result = { passed: maxDrift <= 1, changes, simulatedMomentumMaxDrift };
  if (!result.passed)
    throw new Error(`Native anchoring failed: ${JSON.stringify(result)}`);
  return result;
}

const MAX_DRIFT_PX = 1;
const FINDING_LINE = '[data-finding="3"] p:nth-of-type(3)';
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Distance from the first line visible below the pinned header. */
function topOf(selector: string): number {
  const header = element("#owner > header").getBoundingClientRect();
  return element(selector).getBoundingClientRect().top - header.bottom;
}
const messageSelector = (id: string) => `[data-message-id="${id}"]`;
const button = () =>
  document.querySelector<HTMLElement>('[data-testid="new-messages-button"]');
const read = (selector: string, distance: number) => {
  element("#owner").scrollTop += topOf(selector) - distance;
};
async function visit(update: Parameters<typeof change>[0] = {}) {
  change({ open: false });
  change({ ...update, open: true });
  await wait(150);
}
const change = (
  update: Parameters<Window["conversationFixture"]["change"]>[0],
) => window.conversationFixture.change(update);
async function startOver() {
  change({ open: false });
  sessionStorage.clear();
  window.conversationFixture.reset();
  // The reset mounts a page; let it land before the check uses it.
  await wait(150);
}

const isShown = () =>
  element("#timeline").dataset.ready === "true" ? 0 : Infinity;

const TWELVE = Array.from({ length: 12 }, (_, index) => String(index));

/** Each returns how far, in pixels, the page is from where it should be. */
const returnChecks: Record<string, () => Promise<number[]>> = {
  async firstOpen() {
    change({ ids: TWELVE.slice(0, 6) });
    await visit({ conversationId: "first-open" });
    return [topOf(messageSelector("5"))];
  },
  async shortFinalMessageShownInFull() {
    await visit({ conversationId: "short-final", shortIds: ["11"] });
    const message = element(messageSelector("11")).getBoundingClientRect();
    const view = element("#owner").getBoundingClientRect();
    return [
      Math.max(0, message.bottom - view.bottom),
      Math.max(0, -topOf(messageSelector("11"))),
    ];
  },
  async returnToFinding() {
    read(FINDING_LINE, -7);
    await visit();
    return [topOf(FINDING_LINE) + 7, button() ? Infinity : 0];
  },
  async returnAfterContentAboveGrew() {
    read(FINDING_LINE, -7);
    await visit({ assessmentHeight: 900, expanded: true });
    return [topOf(FINDING_LINE) + 7];
  },
  async returnWhileContentAboveGrows() {
    read(FINDING_LINE, -7);
    await visit();
    change({ assessmentHeight: 900 });
    await nextLayout();
    const inside = topOf(FINDING_LINE) + 7;
    change({ expanded: true });
    await nextLayout();
    return [inside, topOf(FINDING_LINE) + 7];
  },
  async lateReport() {
    read(FINDING_LINE, -7);
    await visit({ reportLoaded: false });
    const shown = isShown();
    change({ reportLoaded: true });
    await nextLayout();
    return [shown, topOf(FINDING_LINE) + 7];
  },
  async readerScrollsBeforeLateReport() {
    read(FINDING_LINE, -7);
    await visit({ reportLoaded: false });
    const owner = element("#owner");
    owner.dispatchEvent(new WheelEvent("wheel", { deltaY: -50 }));
    owner.scrollTop = 120;
    await nextLayout();
    change({ reportLoaded: true });
    await nextLayout();
    return [owner.scrollTop - 120];
  },
  async readerScrollsWithoutInputEvents() {
    await visit({ conversationId: "scrollbar" });
    const owner = element("#owner");
    owner.scrollTop = 700;
    await nextLayout();
    change({ expanded: true });
    change({ expanded: false });
    await nextLayout();
    return [owner.scrollTop - 700];
  },
  async partwayWithNewMessages() {
    read(FINDING_LINE, -7);
    await visit({ ids: [...TWELVE, "12", "13"] });
    const place = topOf(FINDING_LINE) + 7;
    const view = element("#owner").getBoundingClientRect();
    const pill = button()?.getBoundingClientRect();
    if (!pill) {
      return [place, Infinity];
    }

    const isPinned =
      pill.bottom < view.bottom && pill.bottom > view.bottom - 40;
    const centre = (pill.left + pill.right - view.left - view.right) / 2;
    button()?.click();
    await nextLayout();
    return [
      place,
      isPinned ? 0 : Infinity,
      Math.abs(centre) < 20 ? 0 : centre,
      topOf(messageSelector("12")),
      button() ? Infinity : 0,
    ];
  },
  async scrollingToNewMessagesDismissesButton() {
    read(FINDING_LINE, -7);
    await visit({ ids: [...TWELVE, "12", "13"] });
    const offered = button() ? 0 : Infinity;
    read(messageSelector("12"), 300);
    await wait(100);
    return [offered, button() ? Infinity : 0];
  },
  async reachedEndWithNewMessages() {
    element("#owner").scrollTop = 1e6;
    await visit({ ids: [...TWELVE, "12", "13"] });
    return [topOf(messageSelector("12")), button() ? Infinity : 0];
  },
  async firstOpenBeforeRefresh() {
    await visit({ conversationId: "cached", refreshed: false });
    const cached = [isShown(), topOf(messageSelector("11"))];
    change({ ids: [...TWELVE, "12"], refreshed: true });
    await nextLayout();
    return [...cached, topOf(messageSelector("12"))];
  },
  async reachedEndBeforeRefresh() {
    const owner = element("#owner");
    owner.scrollTop = 1e6;
    const end = owner.scrollTop;
    await visit({ refreshed: false });
    const cached = [isShown(), element("#owner").scrollTop - end];
    change({ expanded: true });
    await nextLayout();
    change({ ids: [...TWELVE, "12", "13"], refreshed: true });
    await nextLayout();
    return [...cached, topOf(messageSelector("12")), button() ? Infinity : 0];
  },
  async readerScrollsBeforeRefresh() {
    element("#owner").scrollTop = 1e6;
    await visit({ refreshed: false });
    const owner = element("#owner");
    owner.scrollTop = 700;
    await nextLayout();
    change({ ids: [...TWELVE, "12", "13"], refreshed: true });
    await wait(100);
    return [owner.scrollTop - 700, button() ? 0 : Infinity];
  },
  async rememberedMessageNotLoaded() {
    read(FINDING_LINE, -7);
    await visit({ ids: ["8", "9", "10", "11", "12"] });
    return [topOf(messageSelector("12"))];
  },
  async messagesArrivingBelowDoNotMove() {
    await visit({ conversationId: "arrivals", shortIds: ["11"] });
    const before = element("#owner").scrollTop;
    change({ ids: [...TWELVE, "12"] });
    await nextLayout();
    return [element("#owner").scrollTop - before];
  },
  async optedOut() {
    await visit({ conversationId: "goal", revealLatestOnOpen: false });
    return [element("#owner").scrollTop];
  },
};

/** Landing positions with the production hook and a page replaced per visit. */
export async function runReturnChecks() {
  const offBy: Record<string, number[]> = {};
  for (const [name, check] of Object.entries(returnChecks)) {
    await startOver();
    offBy[name] = await check();
  }
  await startOver();

  const failed = Object.keys(offBy).filter((name) =>
    offBy[name].some((distance) => !(Math.abs(distance) <= MAX_DRIFT_PX)),
  );
  const report = Object.fromEntries(
    Object.entries(offBy).map(([name, distances]) => [
      name,
      distances.map(String).join(", "),
    ]),
  );
  return { passed: failed.length === 0, failed, offBy: report };
}

/** Run once to read a finding and reload, then again to measure the return. */
export async function runReloadCheck() {
  const marker = "conversation-scroll-reload";
  if (history.state !== marker) {
    await startOver();
    read(FINDING_LINE, -7);
    history.replaceState(marker, "");
    location.reload();
    return "Reloading";
  }

  history.replaceState(null, "");
  const offBy = topOf(FINDING_LINE) + 7;
  return { passed: Math.abs(offBy) <= MAX_DRIFT_PX, offBy };
}
