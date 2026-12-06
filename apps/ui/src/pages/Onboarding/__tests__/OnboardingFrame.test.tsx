import { render, screen } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { createHeyTheme } from "@hey-hey/ui-common/context";
import { describe, expect, it } from "vitest";
import { OnboardingFrame } from "../components/OnboardingFrame";

const frameStyle = (mode: "light" | "dark") => {
  const { palette } = createHeyTheme(mode);
  render(
    // Without CSS variables jsdom can resolve the colors the theme picks.
    <ThemeProvider theme={createTheme({ palette })}>
      <OnboardingFrame>content</OnboardingFrame>
    </ThemeProvider>,
  );
  return getComputedStyle(screen.getByTestId("onboarding-frame"));
};

describe("OnboardingFrame appearance", () => {
  it("uses dark text on a light page in light mode", () => {
    const style = frameStyle("light");

    expect(style.backgroundColor).toBe("rgb(250, 250, 250)");
    expect(style.color).toBe("rgb(33, 33, 33)");
    expect(style.getPropertyValue("--branded-text")).toBe("#212121");
  });

  it("keeps light text on a dark page in dark mode", () => {
    const style = frameStyle("dark");

    expect(style.backgroundColor).toBe("rgb(24, 24, 24)");
    expect(style.color).toBe("rgb(255, 255, 255)");
    // The shared pieces fall back to their dark branded colors.
    expect(style.getPropertyValue("--branded-text")).toBe("");
  });
});
