/**
 * Host-owned height reporting for isolated documents that are sized to their
 * content. The frame never scrolls internally.
 */

const HTML_CSS_HEIGHT_MESSAGE = "hey-hey-html-css-height";

export const HTML_CSS_CONTENT_SIZED_CSS =
  "html, body { height: auto !important; max-height: none !important; overflow-y: hidden !important; }";

/**
 * Statements for a host runtime script. `token` must be a JavaScript string
 * literal identifying this frame's channel.
 */
export const buildHtmlCssHeightScript = (token: string): string => `
    let lastHeight = -1;
    const reportHeight = () => {
      const root = document.documentElement;
      // root.scrollHeight is clamped up to the frame's own height, so it would
      // never let the frame shrink; measure the content instead.
      const height = Math.ceil(Math.max(root.getBoundingClientRect().height, document.body ? document.body.scrollHeight : 0));
      if (height === lastHeight) return;
      lastHeight = height;
      parent.postMessage({ type: '${HTML_CSS_HEIGHT_MESSAGE}', channelToken: ${token}, height }, '*');
    };
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(reportHeight);
      observer.observe(document.documentElement);
      if (document.body) observer.observe(document.body);
    }
    if (typeof addEventListener === 'function') {
      addEventListener('load', reportHeight);
      addEventListener('resize', reportHeight);
    }
    reportHeight();`;

export const readHtmlCssHeight = (
  value: unknown,
  channelToken: string,
): number | null => {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  if (
    message.type !== HTML_CSS_HEIGHT_MESSAGE ||
    message.channelToken !== channelToken ||
    typeof message.height !== "number"
  )
    return null;
  return Number.isFinite(message.height) && message.height > 0
    ? message.height
    : null;
};
