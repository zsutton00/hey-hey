import { isAxiosError } from "axios";
import {
  ReportAudience,
  ReportEntityRelation,
  ReportRelatedEntityType,
  ReportType,
  type ReportDto,
  type TestReportPayload,
  type ValidationCheckVerdict,
  type ValidationProgressReportPayload,
} from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { upsertVerdict } from "../../components/VerifyWalkthrough/verifyWalkthroughModel";

export type ValidationProgressReport = ReportDto & {
  payload: ValidationProgressReportPayload;
};

export const isValidationProgressReport = (
  report: ReportDto,
): report is ValidationProgressReport =>
  report.payload.reportType === ReportType.ValidationProgress;

/** How many times saving a verdict re-reads progress another tab moved on. */
const SAVE_ATTEMPTS = 5;

const isVersionConflict = (error: unknown): boolean =>
  isAxiosError(error) && error.response?.status === 409;

/**
 * Saves a person's verdict on a Test as a Test report on that Test, beside the
 * results of agent runs. The server credits it to the signed-in person.
 */
export async function saveTestVerdict(
  organizationId: string,
  input: {
    projectId: string;
    agentSessionId: string;
    payload: TestReportPayload;
  },
): Promise<string> {
  const response = await unifiedApiClient.createReport({
    organizationId,
    createReportDto: {
      projectId: input.projectId,
      audience: ReportAudience.ProjectVisible,
      neverExpires: true,
      ragEnabled: false,
      reportType: ReportType.TestReport,
      entities: [
        {
          entityType: ReportRelatedEntityType.Task,
          entityId: input.payload.testId,
          relation: ReportEntityRelation.Primary,
        },
        {
          entityType: ReportRelatedEntityType.AgentSession,
          entityId: input.agentSessionId,
          relation: ReportEntityRelation.Context,
        },
      ],
      payload: input.payload,
    },
  });
  const id = response.data.data?.id;
  if (!id) {
    throw new Error("Saving the Test result returned no report");
  }
  return id;
}

/**
 * Records one verdict in the walkthrough's progress, a child report of the
 * agent's walkthrough that only the person writes. The first verdict creates
 * it. Later ones update it against the version they read, so a verdict given
 * in another tab is never overwritten.
 */
export async function saveWalkthroughVerdict(
  organizationId: string,
  input: {
    projectId: string;
    agentSessionId: string;
    walkthroughReportId: string;
    progress: ValidationProgressReport | null;
    verdict: ValidationCheckVerdict;
  },
): Promise<void> {
  if (!input.progress) {
    await unifiedApiClient.createReport({
      organizationId,
      createReportDto: {
        projectId: input.projectId,
        audience: ReportAudience.ProjectVisible,
        // Progress lives exactly as long as its walkthrough; the server sets it.
        ragEnabled: false,
        parentReportId: input.walkthroughReportId,
        reportType: ReportType.ValidationProgress,
        entities: [
          {
            entityType: ReportRelatedEntityType.AgentSession,
            entityId: input.agentSessionId,
            relation: ReportEntityRelation.Primary,
          },
        ],
        payload: {
          reportType: ReportType.ValidationProgress,
          summary: "Verdicts given in the validation walkthrough.",
          walkthroughReportId: input.walkthroughReportId,
          verdicts: [input.verdict],
        },
      },
    });
    return;
  }

  let current = input.progress;
  for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt += 1) {
    try {
      await unifiedApiClient.updateReport({
        organizationId,
        reportId: current.id,
        updateReportDto: {
          expectedVersion: current.version,
          payload: {
            ...current.payload,
            verdicts: upsertVerdict(current.payload.verdicts, input.verdict),
          },
        },
      });
      return;
    } catch (error) {
      if (!isVersionConflict(error) || attempt === SAVE_ATTEMPTS) {
        throw error;
      }
      const latest = (
        await unifiedApiClient.getReport({
          organizationId,
          reportId: current.id,
        })
      ).data.data;
      if (!latest || !isValidationProgressReport(latest)) {
        throw new Error("The walkthrough progress could not be read again");
      }
      current = latest;
    }
  }
}
