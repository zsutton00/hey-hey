import React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BrandedAppearanceProvider } from "../../../BrandedFrame";
import { SubmitButton } from "../../../SubmitButton";
import { ButtonGroupField } from "../ButtonGroupField";
import { SelectField } from "../SelectField";
import type { FieldConfig } from "../types";

const config: FieldConfig = {
  field: "team_size",
  description: "What is your team size for this project?",
  type: "button_group",
  required: true,
  options: ["Solo (1 person)", "Small team (2–5 people)"],
};

const context = {
  conversationId: "conversation-1",
  projectId: "project-1",
  organizationId: "organization-1",
};

describe("onboarding answer chips on the branded frame", () => {
  it("shows choices as a radio group and replies with the chosen option", async () => {
    const onChange = vi.fn();
    render(
      <BrandedAppearanceProvider value>
        <ButtonGroupField
          config={config}
          value="Small team (2–5 people)"
          onChange={onChange}
          context={context}
          isSubmitted={false}
        />
      </BrandedAppearanceProvider>,
    );

    const group = screen.getByRole("radiogroup", { name: config.description });
    const selected = within(group).getByRole("radio", {
      name: "Small team (2–5 people)",
    });
    const other = within(group).getByRole("radio", { name: "Solo (1 person)" });

    expect(screen.getByTestId("branded-question-header")).toHaveTextContent(
      `Q${config.description}*`,
    );
    expect(selected).toBeChecked();
    expect(other).not.toBeChecked();

    await userEvent.click(other);

    expect(onChange).toHaveBeenCalledWith("Solo (1 person)");
  });

  it("shows a select question as the same radio card and replies with the option value", async () => {
    const onChange = vi.fn();
    const selectConfig: FieldConfig = {
      field: "project_state",
      description: "How would you describe the current state of this project?",
      type: "select",
      required: true,
      options: ["New/Greenfield", "Early", "Existing/Mature", "Legacy"],
    };
    render(
      <BrandedAppearanceProvider value>
        <SelectField
          config={selectConfig}
          value="Early"
          onChange={onChange}
          context={context}
          isSubmitted={false}
        />
      </BrandedAppearanceProvider>,
    );

    const group = screen.getByRole("radiogroup", {
      name: selectConfig.description,
    });

    expect(screen.getByTestId("branded-question-header")).toHaveTextContent(
      `Q${selectConfig.description}*`,
    );
    expect(within(group).getByRole("radio", { name: "Early" })).toBeChecked();

    await userEvent.click(within(group).getByRole("radio", { name: "Legacy" }));

    expect(onChange).toHaveBeenCalledWith("Legacy");
  });

  it("renders Send as the white primary button", () => {
    render(
      <BrandedAppearanceProvider value>
        <SubmitButton>Send</SubmitButton>
      </BrandedAppearanceProvider>,
    );

    expect(
      getComputedStyle(screen.getByRole("button", { name: "Send" }))
        .backgroundColor,
    ).toBe("rgb(255, 255, 255)");
  });
});
