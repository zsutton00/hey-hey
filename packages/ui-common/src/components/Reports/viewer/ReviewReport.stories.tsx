import type { Meta, StoryObj } from "@storybook/react";
import "../../../i18n";
import { ReportViewer } from "../ReportViewer";
import {
  buildReviewReport,
  pagingReviewPayload,
  reachabilityReviewPayload,
  requirementReviewPayload,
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

export const FulfilledRequirements: Story = {
  args: { report: buildReviewReport(requirementReviewPayload, 4) },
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

/** A version 2 Review keeps the correctness, reachability and impact labels it was rated by. */
export const EarlierRatings: Story = {
  args: { report: buildReviewReport(reachabilityReviewPayload, 2) },
};
