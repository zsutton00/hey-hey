import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import userEvent from "@testing-library/user-event";
import { fireEvent, within } from "@testing-library/react";
import { mountLanding } from "./mountLanding";
import { rememberSignIn } from "./signInMemory";

let cleanup: (() => void) | undefined;
const stubAvailability = (available: boolean) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: { available } }), { status: 200 }),
      ),
    ),
  );

const stubReducedMotion = () =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("reduced-motion"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList,
  );

beforeEach(() => {
  // No browser session unless a test provides one.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  globalThis.mswServer.use(
    http.post("*/auth/refresh", () => new HttpResponse(null, { status: 401 })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup?.();
  vi.restoreAllMocks();
  rememberSignIn(false);
  window.localStorage.clear();
  document.body.replaceChildren();
  delete (window as unknown as Record<string, unknown>)
    .__HEY_HEY_RUNTIME_CONFIG__;
});

describe("standalone landing", () => {
  it("omits Try demo when the demo is switched off", async () => {
    stubAvailability(false);
    const root = document.createElement("div");
    document.body.append(root);
    cleanup = mountLanding(root);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await Promise.resolve();

    expect(within(root).queryByRole("link", { name: /Try demo/ })).toBeNull();
    expect(
      within(root).getByRole("link", { name: /Sign in/ }),
    ).toBeInTheDocument();
  });

  it("uses regular links to enter the application and preserves marketing copy", async () => {
    stubAvailability(true);
    stubReducedMotion();
    const root = document.createElement("div");
    document.body.append(root);
    cleanup = mountLanding(root);
    const page = within(root);
    expect(
      page.getByRole("heading", { name: "A living workspace" }),
    ).toBeInTheDocument();
    expect(page.getByRole("link", { name: "Help" })).toHaveAttribute(
      "href",
      "/help/",
    );
    expect(page.getByRole("link", { name: "Blog" })).toHaveAttribute(
      "href",
      "/blog/",
    );
    expect(page.getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/zsutton00/hey-hey",
    );
    expect(page.getByRole("link", { name: /^Join/ })).toHaveAttribute(
      "href",
      "/request-access",
    );
    expect(await page.findByRole("link", { name: /Try demo/ })).toHaveAttribute(
      "href",
      "/demo",
    );
    expect(page.getByRole("link", { name: /Sign in/ })).toHaveAttribute(
      "href",
      "/login",
    );
    for (const [name, description] of [
      [/^Join/, "Start your project"],
      [/^Try demo/, "Try a demo project"],
      [/^Sign in/, "Return to building"],
    ] as const) {
      expect(page.getByRole("link", { name })).toHaveTextContent(description);
    }
    expect(page.getByRole("link", { name: "Terms" })).toHaveAttribute(
      "href",
      "/terms",
    );
    expect(root.querySelector("video")).toBeNull();

    await userEvent.click(
      page.getByRole("button", { name: "Show product video 2" }),
    );
    expect(
      page.getByRole("heading", { name: "Use the plan you already have" }),
    ).toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Show product video 2" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("loads one video and pauses during interaction", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query.includes("max-width"),
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => {});
    const root = document.createElement("div");
    document.body.append(root);
    cleanup = mountLanding(root);
    expect(root.querySelectorAll("video")).toHaveLength(1);
    expect(play).toHaveBeenCalled();
    fireEvent.mouseEnter(root.querySelector(".landing-videos")!);
    expect(pause).toHaveBeenCalled();
    fireEvent.mouseLeave(root.querySelector(".landing-videos")!);
    expect(play).toHaveBeenCalledTimes(2);
    cleanup();
    cleanup = undefined;
    expect(root).toBeEmptyDOMElement();
  });

  const highlighted = (root: HTMLElement) =>
    [...root.querySelectorAll(".landing-entry__card--highlighted")].map(
      (card) => card.getAttribute("href"),
    );
  const mount = () => {
    const root = document.createElement("div");
    document.body.append(root);
    cleanup = mountLanding(root);
    return root;
  };

  it("draws the cards unhighlighted, then highlights Join for a new visitor", async () => {
    stubAvailability(true);
    stubReducedMotion();
    const root = mount();
    const join = within(root).getByRole("link", { name: /^Join/ });
    const signIn = within(root).getByRole("link", { name: /^Sign in/ });
    expect(highlighted(root)).toEqual([]);
    // Try demo's place is held between the other two cards.
    expect(root.querySelector(".landing-entry")!.children).toHaveLength(3);

    await vi.waitFor(() =>
      expect(highlighted(root)).toEqual(["/request-access"]),
    );
    await within(root).findByRole("link", { name: /Try demo/ });
    expect(join).toBeInTheDocument();
    expect(signIn).toBeInTheDocument();
    expect(root.querySelector(".landing-entry")!.children).toHaveLength(3);
  });

  it("keeps a signed-out visitor on the highlighted Sign in card", async () => {
    stubAvailability(false);
    stubReducedMotion();
    rememberSignIn(true);
    rememberSignIn(false);
    const root = mount();

    await vi.waitFor(() => expect(highlighted(root)).toEqual(["/login"]));
    expect(
      within(root).getByRole("link", { name: /^Sign in/ }),
    ).toHaveAttribute("href", "/login");
  });

  it("keeps Sign in highlighted when the session check fails", async () => {
    stubAvailability(false);
    stubReducedMotion();
    rememberSignIn(true);
    const root = mount();

    await vi.waitFor(
      () =>
        expect(console.warn).toHaveBeenCalledWith(
          "Landing page is showing the signed-out actions.",
          expect.anything(),
        ),
      { timeout: 15_000 },
    );
    expect(highlighted(root)).toEqual(["/login"]);
    expect(
      within(root).getByRole("link", { name: /^Sign in/ }),
    ).toHaveAttribute("href", "/login");
  }, 20_000);

  it("turns the returning card into My Projects for a confirmed session", async () => {
    stubAvailability(true);
    stubReducedMotion();
    globalThis.mswServer.use(
      http.post("*/auth/refresh", () =>
        HttpResponse.json({
          data: {
            accessToken: "access-token",
            expiresIn: 900,
            user: {
              id: "00000000-0000-4000-8000-000000000001",
              email: "owner@example.test",
              name: "Owner",
              isActive: true,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              currentOrganizationId: "00000000-0000-4000-8000-000000000002",
            },
          },
        }),
      ),
    );
    rememberSignIn(true);
    const root = mount();
    const page = within(root);
    const card = page.getByRole("link", { name: /^Sign in/ });
    card.focus();

    // The first load of the authentication code is slow under test.
    expect(
      await page.findByRole(
        "link",
        { name: /^My Projects Return to building/ },
        { timeout: 15_000 },
      ),
    ).toBe(card);
    expect(card).toHaveAttribute("href", "/home");
    expect(card).toHaveFocus();
    await vi.waitFor(() => expect(highlighted(root)).toEqual(["/home"]));
    expect(page.getByRole("link", { name: /^Join/ })).toBeInTheDocument();
    expect(
      page.getByRole("link", { name: "Start Your Journey" }),
    ).toHaveAttribute("href", "/home");
  }, 20_000);

  it("does not check the session in a browser that never signed in", async () => {
    stubAvailability(false);
    stubReducedMotion();
    const requests: string[] = [];
    const record = ({ request }: { request: Request }) => {
      requests.push(request.url);
    };
    globalThis.mswServer.events.on("request:start", record);
    cleanup = mountLanding(document.createElement("div"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    globalThis.mswServer.events.removeListener("request:start", record);

    expect(requests).toEqual([]);
  });

  it.each([
    { platform: "MacIntel", maxTouchPoints: 0, preferred: "Mac" },
    { platform: "Win32", maxTouchPoints: 0, preferred: "Windows" },
    { platform: "Linux x86_64", maxTouchPoints: 0, preferred: null },
    { platform: "MacIntel", maxTouchPoints: 5, preferred: null },
  ])(
    "offers both downloads and emphasizes the matching desktop OS ($platform, $maxTouchPoints touch points)",
    ({ platform, maxTouchPoints, preferred }) => {
      vi.stubGlobal("navigator", { platform, maxTouchPoints });
      stubAvailability(false);
      stubReducedMotion();
      (
        window as unknown as Record<string, unknown>
      ).__HEY_HEY_RUNTIME_CONFIG__ = {
        macDownloadUrl: "https://downloads.example.test/Hey-Hey-arm64.dmg",
        windowsDownloadUrl: "https://downloads.example.test/HeyHey-Setup.exe",
      };
      const root = document.createElement("div");
      document.body.append(root);
      cleanup = mountLanding(root);
      const page = within(root);

      expect(
        page.getByRole("link", { name: /Download for Mac/ }),
      ).toHaveAttribute(
        "href",
        "https://downloads.example.test/Hey-Hey-arm64.dmg",
      );
      expect(
        page.getByRole("link", { name: /Download for Windows.*Windows 11/ }),
      ).toHaveAttribute(
        "href",
        "https://downloads.example.test/HeyHey-Setup.exe",
      );
      expect(
        page.getByText("Linux coming soon").closest("a, button"),
      ).toBeNull();
      const preferredLinks = root.querySelectorAll("a[data-preferred]");
      expect([...preferredLinks]).toEqual(
        preferred
          ? [
              page.getByRole("link", {
                name: new RegExp(`Download for ${preferred}`),
              }),
            ]
          : [],
      );
    },
  );

  it.each([undefined, "http://downloads.example.test/Hey-Hey-arm64.dmg"])(
    "shows no Mac download without a published https URL (%s)",
    (macDownloadUrl) => {
      stubAvailability(false);
      stubReducedMotion();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      (
        window as unknown as Record<string, unknown>
      ).__HEY_HEY_RUNTIME_CONFIG__ = { macDownloadUrl };
      const root = document.createElement("div");
      document.body.append(root);
      cleanup = mountLanding(root);

      expect(
        within(root).queryByRole("link", { name: /Download for Mac/ }),
      ).toBeNull();
    },
  );
});
