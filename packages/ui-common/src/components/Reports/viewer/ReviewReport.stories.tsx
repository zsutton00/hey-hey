import type { Meta, StoryObj } from "@storybook/react";
import "../../../i18n";
import { ReportViewer } from "../ReportViewer";
import {
  buildReviewReport,
  pagingReviewPayload,
} from "./reviewReport.fixtures";

const meta: Meta<typeof ReportViewer> = {
  title: "Components/Reports/ReviewReport",
  component: ReportViewer,
  parameters: { layout: "padded" },
};

export default meta;

type Story = StoryObj<typeof ReportViewer>;

export const FindingsAndQuestion: Story = {
  args: { report: buildReviewReport(pagingReviewPayload) },
};

export const NoFindings: Story = {
  args: {
    report: buildReviewReport({
      ...pagingReviewPayload,
      findings: [],
      questions: [],
    }),
  },
};
