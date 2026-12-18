import type {
  SuggestionDecisionMetadata,
  SuggestionDecisionRequestDto,
  SuggestionDecisionResponseDto,
  SuggestionType,
} from "../../api";
import { suggestionsClient } from "../../clients/serviceClients";
import {
  toOpenApiConversationId,
  toOpenApiMessageId,
} from "../../clients/contractIdentifierAdapters";
import { useMutation } from "../core/useMutation";

export interface SuggestionDecisionVariables {
  organizationId: string;
  type: SuggestionType;
  suggestionId: string;
  accepted: boolean;
  sourceConversationId: string;
  /** Omitted for a decision about a subject that is not a message. */
  sourceMessageId?: string;
  metadata?: SuggestionDecisionMetadata;
}

export interface UseSuggestionDecisionOptions {
  onSuccess?: (decision: SuggestionDecisionResponseDto) => void;
  onError?: (error: Error) => void;
  onSettled?: () => void;
}

/** Records one decision; the same type and id always name the same record. */
export const recordSuggestionDecision = async ({
  organizationId,
  type,
  suggestionId,
  accepted,
  sourceConversationId,
  sourceMessageId,
  metadata,
}: SuggestionDecisionVariables): Promise<SuggestionDecisionResponseDto> => {
  const request: SuggestionDecisionRequestDto = {
    accepted,
    sourceConversationId: toOpenApiConversationId(sourceConversationId),
    ...(sourceMessageId
      ? { sourceMessageId: toOpenApiMessageId(sourceMessageId) }
      : {}),
    metadata,
  };

  const response = await suggestionsClient.recordSuggestionDecision({
    organizationId: organizationId,
    type: type,
    suggestionId: suggestionId,
    suggestionDecisionRequestDto: request,
  });

  const decision = response.data?.data;
  if (!decision) {
    throw new Error("No suggestion decision returned from API");
  }

  return decision;
};

export const useSuggestionDecision = (
  options: UseSuggestionDecisionOptions = {},
) => {
  return useMutation(recordSuggestionDecision, options);
};
