import type {
  ImplementReportPayload,
  ProjectChangeRecord,
} from "@hey-hey/ui-common/api";
import { distinctPlaces } from "./changePlaces";

const NON_FOCAL_ENTITY_TYPES = new Set(["AGENT_SESSION", "SERVICE"]);

/** What a change record is about, for every place that lists one. */
export const summarizeChangeRecord = (
  { report, commits }: ProjectChangeRecord,
  payload: ImplementReportPayload,
) => {
  const edits = payload.edits ?? [];

  return {
    session: report.entities.find(
      (entity) => entity.entityType === "AGENT_SESSION",
    ),
    service: report.entities.find((entity) => entity.entityType === "SERVICE"),
    focal:
      report.entities.find((entity) => entity.entityType === "TASK") ??
      report.entities.find(
        (entity) => !NON_FOCAL_ENTITY_TYPES.has(entity.entityType),
      ),
    edits,
    fileCount: edits.length
      ? new Set(edits.map((edit) => edit.path)).size
      : payload.filesChanged.length,
    places: distinctPlaces(edits),
    committed: commits.length > 0,
  };
};
