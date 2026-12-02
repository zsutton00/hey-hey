import {
  findCompletedFeatureReferenceMatches,
  type FeatureReferenceIndex,
  type FeatureReferenceTitleMatch,
} from "./featureReferenceIndex";

export interface ReferenceMatchRun {
  runId: string;
  text: string;
}

export type ReferenceMatchMessage =
  | { type: "set-index"; indexVersion: string; index: FeatureReferenceIndex }
  | {
      type: "match";
      requestId: number;
      indexVersion: string;
      runs: ReferenceMatchRun[];
    };

export interface ReferenceMatchResult {
  requestId: number;
  indexVersion: string;
  runs: { runId: string; matches: FeatureReferenceTitleMatch[] }[];
}

export function createReferenceMatchHandler(
  reply: (result: ReferenceMatchResult) => void,
): (message: ReferenceMatchMessage) => void {
  let currentIndex:
    Extract<ReferenceMatchMessage, { type: "set-index" }> | undefined;

  return (message) => {
    if (message.type === "set-index") {
      currentIndex = message;
      return;
    }

    if (currentIndex?.indexVersion === message.indexVersion) {
      const { index } = currentIndex;
      reply({
        requestId: message.requestId,
        indexVersion: message.indexVersion,
        runs: message.runs.map(({ runId, text }) => ({
          runId,
          matches: findCompletedFeatureReferenceMatches(text, index),
        })),
      });
    }
  };
}
