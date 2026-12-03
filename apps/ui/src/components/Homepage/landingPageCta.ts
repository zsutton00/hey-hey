import { readLandingRuntimeConfig } from "./landingRuntimeConfig";

export type LandingCtaState = "welcome" | "signed-out" | "authenticated";

export const landingCtaByState = {
  "signed-out": {
    primary: {
      label: "Join",
      description: "Start your project",
      // Person with a plus: a new account.
      iconPath:
        "M9 11a4 4 0 100-8 4 4 0 000 8zM2.5 20a6.5 6.5 0 0113 0M19 8v6M16 11h6",
      path: "/request-access",
    },
    demo: {
      label: "Try demo",
      description: "Try a demo project",
      // Play.
      iconPath: "M7 4.5v15L19.5 12z",
      path: "/demo",
    },
    secondary: {
      label: "Sign in",
      description: "Return to building",
      // Key.
      iconPath:
        "M8 19a4 4 0 100-8 4 4 0 000 8zM10.8 12.2L19.5 3.5M16 7l3 3M13.5 9.5l2 2",
      path: "/login",
    },
  },
  authenticated: {
    primary: { label: "Go to my projects", path: "/home" },
  },
} as const;

// The landing page is static and cannot use the application runtime, so it
// reads the API's public availability answer with a plain request. Anything
// short of a confirmed "available" hides the demo entry rather than offering a
// start that could be refused.
export async function fetchDemoSandboxAvailable(): Promise<boolean> {
  const apiUrl = readLandingRuntimeConfig().apiUrl || "/api/v1";
  try {
    const response = await fetch(
      `${apiUrl.replace(/\/$/, "")}/demo-sandboxes/availability`,
    );
    if (!response.ok) return false;
    const body = (await response.json()) as { data?: { available?: unknown } };
    return body.data?.available === true;
  } catch {
    return false;
  }
}

export function getLandingCtaState(input: {
  isWelcomeFlow: boolean;
  user: { userId: string } | null;
}): LandingCtaState {
  if (input.isWelcomeFlow) return "welcome";
  return input.user ? "authenticated" : "signed-out";
}
