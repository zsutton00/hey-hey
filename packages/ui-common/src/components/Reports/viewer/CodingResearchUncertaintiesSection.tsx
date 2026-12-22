import { Stack } from "@mui/material";
import React from "react";
import type { CodingResearchUncertainty } from "../../../api";
import { ConversationUncertainty } from "../../Uncertainties/ConversationUncertainty";
import { ConversationCardRelatedRows } from "../../Conversation/Card";

export interface CodingResearchUncertaintiesSectionProps {
  uncertainties: CodingResearchUncertainty[];
  reportTestId: string;
  /** The saved report, whose uncertainties never change. */
  reportId?: string;
}

export const CodingResearchUncertaintiesSection: React.FC<
  CodingResearchUncertaintiesSectionProps
> = ({ uncertainties, reportTestId, reportId }) => {
  if (uncertainties.length === 0) {
    return null;
  }

  const categories = [
    ...new Set(uncertainties.map(({ category }) => category)),
  ];
  return (
    <Stack
      data-testid={`${reportTestId}-coding-research-uncertainties`}
      sx={{ mt: 1 }}
    >
      <Stack spacing={1.25}>
        {categories.map((category) => (
          <Stack
            key={category}
            data-testid={`${reportTestId}-coding-research-uncertainties-${category}`}
          >
            <Stack spacing={1}>
              {uncertainties.map((uncertainty, position) => {
                if (uncertainty.category !== category) {
                  return null;
                }

                const index = uncertainties
                  .slice(0, position)
                  .filter((earlier) => earlier.category === category).length;

                return (
                  <ConversationUncertainty
                    key={position}
                    testId={`${reportTestId}-coding-research-uncertainty-${category}-${index}`}
                    cardId={reportId && `${reportId}:${position}`}
                    uncertainty={uncertainty}
                    showAnswerBand={false}
                  >
                    {uncertainty.references.length > 0 ? (
                      <ConversationCardRelatedRows
                        dividers={false}
                        rows={uncertainty.references.map((reference) => ({
                          key: `${reference.entityType}-${reference.entityId}`,
                          mention: {
                            entityType: reference.entityType,
                            entityId: reference.entityId,
                            entityName: reference.title,
                          },
                        }))}
                      />
                    ) : null}
                  </ConversationUncertainty>
                );
              })}
            </Stack>
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
};
