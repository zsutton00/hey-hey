import { vi } from "vitest";

/**
 * jsdom has no layout, so elements are stacked in document order. A leaf takes
 * its `data-height`, or one line if it has text. This shows which move is
 * chosen; real landing positions are measured in browsers.
 */
export const VIEW_HEIGHT = 600;
const LINE_HEIGHT = 20;

const isOwner = (element: Element): boolean => element.tagName === "MAIN";

export const heightOf = (element: Element): number => {
  if (element.children.length) {
    return Array.from(element.children).reduce(
      (sum, child) => sum + heightOf(child),
      0,
    );
  }

  const declared = element.getAttribute("data-height");
  return declared === null
    ? element.textContent
      ? LINE_HEIGHT
      : 0
    : Number(declared);
};

const topOf = (element: Element): number => {
  const parent = element.parentElement;
  if (!parent || isOwner(element)) {
    return 0;
  }

  const siblings = Array.from(parent.children);
  const start = isOwner(parent) ? -parent.scrollTop : topOf(parent);
  return siblings
    .slice(0, siblings.indexOf(element))
    .reduce((sum, sibling) => sum + heightOf(sibling), start);
};

export const stubStackedLayout = () =>
  vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const top = topOf(this);
      const height = isOwner(this) ? VIEW_HEIGHT : heightOf(this);
      return { top, height, bottom: top + height } as DOMRect;
    });

/** Lets an element scroll within its stacked content, as a browser would. */
export const makeScrollable = (
  owner: HTMLElement,
  viewHeight = VIEW_HEIGHT,
): void => {
  Object.defineProperties(owner, {
    clientHeight: { configurable: true, value: viewHeight },
    scrollTo: {
      configurable: true,
      value: ({ top = 0 }: ScrollToOptions) => {
        const furthest = Math.max(0, heightOf(owner) - viewHeight);
        owner.scrollTop = Math.min(top, furthest);
      },
    },
  });
};

/** Returns a function reporting whether the observed message is in view. */
export const stubIntersections = () => {
  let report: (isIntersecting: boolean) => void = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private readonly callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        if (!target.hasAttribute("data-message-id")) {
          return;
        }
        report = (isIntersecting) =>
          this.callback(
            [{ isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  return (isIntersecting: boolean) => report(isIntersecting);
};
