import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
  EntityType,
  ReportAudience,
  ReportType,
  RequirementTestsOutcome,
  type ReportDto,
  type RequirementTestsReportPayload,
} from "../../../api";
import { ReportViewer } from "../ReportViewer";

const featureId = "3f1c2b9a-6d4e-4a7b-9c21-000000000010";
const requirementId = "3f1c2b9a-6d4e-4a7b-9c21-000000000020";
const removedRequirementId = "3f1c2b9a-6d4e-4a7b-9c21-000000000021";
const proposalId = "3f1c2b9a-6d4e-4a7b-9c21-000000000060";

vi.mock("../../../data/hooks/usePlatformAdminAccess", () => ({
  usePlatformAdminAccess: () => ({ isPlatformAdmin: false, isResolved: true }),
}));

vi.mock("../../../data/hooks/useEntityNames", () => ({
  useEntityNames: () => ({
    names: new Map([[`${EntityType.Proposal}:${proposalId}`, "Lockout Test"]]),
    isLoading: false,
    error: null,
  }),
}));

vi.mock("../../../data/hooks/useFeatureDocumentContent", () => ({
  useFeatureDocumentContent: () => ({
    entries: new Map([
      [
        featureId,
        {
          status: "ready",
          data: {
            name: "Account Lockout",
            sections: [
              {
                key: "requirements",
                materializedMarkdown: JSON.stringify({
                  records: [
                    {
                      id: requirementId,
                      statement: "Five failed sign-ins lock the account.",
                      designedBy: [],
                      fulfilledBy: [],
                      contracts: [],
                    },
                  ],
                }),
              },
            ],
          },
        },
      ],
    ]),
    retry: vi.fn(),
  }),
}));

const reportWith = (
  payload: Omit<RequirementTestsReportPayload, "reportType" | "summary">,
) =>
  ({
    id: "requirement-tests",
    organizationId: "org-1",
    projectId: "project-1",
    audience: ReportAudience.ProjectVisible,
    version: 1,
    schemaVersion: 1,
    sourceExecutionId: "exec-1",
    createdAt: "2026-12-20T00:00:00.000Z",
    expiresAt: "2027-01-20T00:00:00.000Z",
    entities: [],
    reportType: ReportType.RequirementTests,
    title: "Requirement Tests",
    payload: { reportType: "REQUIREMENT_TESTS", summary: "Tests.", ...payload },
  }) as unknown as ReportDto;

describe("a session's list of requirement Tests", () => {
  it("names proposed Tests and shows the wording of each requirement without one", () => {
    render(
      <ReportViewer
        report={reportWith({
          outcome: RequirementTestsOutcome.Failed,
          failureReason: "The provider stopped.",
          testsAdded: [{ proposalId }],
          testsUpdated: [],
          requirementsWithoutTests: [
            { featureId, requirementId, reason: "The provider stopped." },
            { featureId, requirementId: removedRequirementId },
          ],
          unreadableFeatureIds: [],
        })}
      />,
      { wrapper: MemoryRouter },
    );

    expect(screen.getByTestId(/requirement-tests-added$/)).toHaveTextContent(
      "Lockout Test",
    );
    expect(screen.getByTestId(/requirement-tests-failed$/)).toHaveTextContent(
      "The provider stopped.",
    );
    const [known, removed] = within(
      screen.getByTestId(/requirement-tests-gaps$/),
    ).getAllByTestId(/requirement-tests-gap$/);
    expect(known).toHaveTextContent("Account Lockout");
    expect(known).toHaveTextContent("Five failed sign-ins lock the account.");
    // A requirement removed since is still listed, not dropped.
    expect(removed).toHaveTextContent("Account Lockout");
  });
});
