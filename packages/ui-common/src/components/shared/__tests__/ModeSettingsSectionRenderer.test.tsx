import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { ModeSettingsSectionRenderer } from "../ModeSettingsSectionRenderer";
import {
  isModeSettingsSection,
  readModeProjectAssistantSetting,
  serializeModeSettings,
} from "../modeFilesSection";
import { taskContentToSectionInputs } from "../../../utils/workItemSections";

vi.mock("../../../data/hooks/useWorkItemTypes", () => ({
  useWorkItemTypes: () => ({
    workItemTypes: [
      { status: "ACTIVE", definition: { key: "STANDARD" } },
      { status: "ACTIVE", definition: { key: "BUG" } },
      { status: "ARCHIVED", definition: { key: "RETIRED" } },
    ],
  }),
}));

const settings = (enabled: boolean) =>
  JSON.stringify({
    schemaVersion: "project-mode-settings.v1",
    projectAssistant: { enabled },
  });

describe("ModeSettingsSectionRenderer", () => {
  it("does not imply a complete comparison when current settings are unreadable", () => {
    render(
      <ModeSettingsSectionRenderer
        content={settings(true)}
        previousContent="broken"
      />,
    );
    expect(
      screen.getByTestId("mode-settings-current-unavailable"),
    ).toHaveTextContent("Current MODE settings could not be read");
    expect(
      screen.queryByTestId("mode-settings-project-assistant"),
    ).not.toBeInTheDocument();
  });

  it.each([
    [settings(true), "On", "true"],
    [settings(false), "Off", "false"],
    ["", "On", "true"],
    [undefined, "On", "true"],
  ])(
    "shows the stored Project Assistant choice for %s",
    (content, label, enabled) => {
      render(<ModeSettingsSectionRenderer content={content} />);

      const value = screen.getByTestId("mode-settings-project-assistant");
      expect(value).toHaveTextContent(`Project Assistant: ${label}`);
      expect(value).toHaveAttribute("data-enabled", enabled);
    },
  );

  it("shows the change when a proposal flips the setting", () => {
    render(
      <ModeSettingsSectionRenderer
        content={settings(false)}
        previousContent={settings(true)}
      />,
    );

    expect(
      screen.getByTestId("mode-settings-project-assistant"),
    ).toHaveTextContent("Project Assistant: On → Off");
  });

  it.each([
    ["not JSON", "{"],
    [
      "unknown version",
      '{"schemaVersion":"v9","projectAssistant":{"enabled":true}}',
    ],
    [
      "non-boolean value",
      '{"schemaVersion":"project-mode-settings.v1","projectAssistant":{"enabled":"yes"}}',
    ],
  ])("fails closed for %s", (_label, content) => {
    render(<ModeSettingsSectionRenderer content={content} />);

    expect(
      screen.getByTestId("mode-settings-section-unavailable"),
    ).toBeInTheDocument();
  });

  it("emits the canonical settings value when toggled in the editor", () => {
    const onChange = vi.fn();
    render(<ModeSettingsSectionRenderer content="" onChange={onChange} />);

    const toggle = screen.getByLabelText("Run Project Assistant");
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    expect(onChange).toHaveBeenCalledWith(settings(false));
  });
});

describe("ModeSettingsSectionRenderer eligible types", () => {
  const withTypes = (keys: string[]) =>
    JSON.stringify({
      schemaVersion: "project-mode-settings.v1",
      projectAssistant: { enabled: true },
      eligibleWorkItemTypeKeys: keys,
    });

  it("shows the default label when the mode has no list", () => {
    render(<ModeSettingsSectionRenderer content={settings(true)} />);

    expect(
      screen.getByTestId("mode-settings-eligible-types"),
    ).toHaveTextContent("Eligible work-item types: Default for all modes");
  });

  it("shows a proposal change to the mode's list", () => {
    render(
      <ModeSettingsSectionRenderer
        content={withTypes(["STANDARD", "BUG"])}
        previousContent={settings(true)}
      />,
    );

    expect(
      screen.getByTestId("mode-settings-eligible-types"),
    ).toHaveTextContent(
      "Eligible work-item types: Default for all modes → BUG, STANDARD",
    );
  });

  it("keeps the eligible list when Project Assistant is toggled", () => {
    const onChange = vi.fn();
    render(
      <ModeSettingsSectionRenderer
        content={withTypes(["BUG", "STANDARD"])}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByLabelText("Run Project Assistant"));

    expect(onChange).toHaveBeenCalledWith(
      JSON.stringify({
        schemaVersion: "project-mode-settings.v1",
        projectAssistant: { enabled: false },
        eligibleWorkItemTypeKeys: ["BUG", "STANDARD"],
      }),
    );
  });

  it("fails closed for an empty eligible list", () => {
    render(<ModeSettingsSectionRenderer content={withTypes([])} />);

    expect(
      screen.getByTestId("mode-settings-section-unavailable"),
    ).toBeInTheDocument();
  });
});

describe("Available in", () => {
  const stored = JSON.stringify({
    schemaVersion: "project-mode-settings.v1",
    projectAssistant: { enabled: true },
    sessionRole: "review",
    eligibleWorkItemTypeKeys: ["FEATURE"],
    availableIn: ["coding_session", "discuss"],
  });

  it("keeps every other setting when one is changed on the edit screen", () => {
    const onChange = vi.fn();
    render(
      <ModeSettingsSectionRenderer content={stored} onChange={onChange} />,
    );

    fireEvent.click(screen.getByLabelText("Run Project Assistant"));

    expect(JSON.parse(onChange.mock.calls[0][0])).toEqual({
      schemaVersion: "project-mode-settings.v1",
      projectAssistant: { enabled: false },
      sessionRole: "review",
      eligibleWorkItemTypeKeys: ["FEATURE"],
      availableIn: ["coding_session", "discuss"],
    });
  });

  it("changes where the mode is available and never clears the last place", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ModeSettingsSectionRenderer content={stored} onChange={onChange} />,
    );

    fireEvent.click(screen.getByLabelText("Coding sessions"));
    const discussOnly = onChange.mock.calls[0][0];
    expect(JSON.parse(discussOnly).availableIn).toEqual(["discuss"]);

    rerender(
      <ModeSettingsSectionRenderer content={discussOnly} onChange={onChange} />,
    );
    expect(screen.getByLabelText("Discuss")).toBeDisabled();
  });

  it("shows coding sessions only for a mode without the setting, and the change in review", () => {
    render(
      <ModeSettingsSectionRenderer
        content={stored}
        previousContent={settings(true)}
      />,
    );

    expect(screen.getByTestId("mode-settings-available-in")).toHaveTextContent(
      "Available in: Coding sessions → Coding sessions, Discuss",
    );
  });

  it("warns when a Feature-limited mode cannot be started from a Feature", () => {
    const codingOnly = JSON.stringify({
      ...JSON.parse(stored),
      availableIn: ["coding_session"],
    });
    const { rerender } = render(
      <ModeSettingsSectionRenderer content={codingOnly} />,
    );
    expect(
      screen.getByTestId("mode-settings-feature-unreachable"),
    ).toBeInTheDocument();

    rerender(<ModeSettingsSectionRenderer content={stored} />);
    expect(
      screen.queryByTestId("mode-settings-feature-unreachable"),
    ).not.toBeInTheDocument();
  });
});

describe("MODE settings helpers", () => {
  it("omits an empty eligible list so legacy eligibility is kept", () => {
    const base = {
      enabled: true,
      eligibleWorkItemTypeKeys: [],
      availableIn: null,
      sessionRole: null,
    };
    expect(serializeModeSettings(base)).toBe(settings(true));
    expect(
      serializeModeSettings({
        ...base,
        eligibleWorkItemTypeKeys: ["STANDARD", "BUG"],
      }),
    ).toBe(
      JSON.stringify({
        schemaVersion: "project-mode-settings.v1",
        projectAssistant: { enabled: true },
        eligibleWorkItemTypeKeys: ["BUG", "STANDARD"],
      }),
    );
  });

  it("only matches the MODE settings JSON section", () => {
    expect(
      isModeSettingsSection({ typeKey: "MODE", key: "settings", kind: "json" }),
    ).toBe(true);
    expect(
      isModeSettingsSection({
        typeKey: "STANDARD",
        key: "settings",
        kind: "json",
      }),
    ).toBe(false);
    expect(
      isModeSettingsSection({ typeKey: "MODE", key: "files", kind: "json" }),
    ).toBe(false);
  });

  it("round-trips the serialized value", () => {
    expect(
      readModeProjectAssistantSetting(
        serializeModeSettings({
          enabled: false,
          eligibleWorkItemTypeKeys: null,
          availableIn: ["discuss", "coding_session"],
          sessionRole: "review",
        }),
      ),
    ).toEqual({
      status: "valid",
      enabled: false,
      eligibleWorkItemTypeKeys: null,
      availableIn: ["coding_session", "discuss"],
      sessionRole: "review",
    });
  });

  it("omits an unset JSON section from saved section inputs", () => {
    const inputs = taskContentToSectionInputs(
      { description: "A mode.", files: '{"x":1}', settings: "" },
      {
        selection: {
          status: "resolved",
          typeKey: "MODE",
          sections: [
            {
              key: "description",
              label: "Catalog description",
              kind: "markdown",
            },
            { key: "files", label: "Files", kind: "json" },
            { key: "settings", label: "Session settings", kind: "json" },
          ],
        } as never,
      },
    );

    expect(inputs.map(({ key }) => key)).toEqual(["description", "files"]);
  });
});
