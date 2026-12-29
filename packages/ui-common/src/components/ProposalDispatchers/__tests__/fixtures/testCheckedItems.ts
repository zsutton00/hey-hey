import type { WorkItemTypeDefinitionDto } from "../../../../api";
import type { FeatureContentEntry } from "../../../../data/collections/featureDocumentContent";
import { legacyStatuses } from "../../../../test/fixtures/workItemStatuses";

export const CHECKOUT = "11111111-1111-4111-8111-111111111111";
export const BILLING = "22222222-2222-4222-8222-222222222222";
export const PAY_BY_CARD = "33333333-3333-4333-8333-333333333333";
export const SEND_RECEIPT = "44444444-4444-4444-8444-444444444444";
export const MOCKUP = "55555555-5555-4555-8555-555555555555";

const snapshot = {
  fingerprint: `sha256:${"a".repeat(64)}`,
  takenAt: "2026-11-30T08:00:00.000Z",
};

export const cardCitation = {
  featureId: CHECKOUT,
  requirementId: PAY_BY_CARD,
  snapshot,
};
export const receiptCitation = {
  featureId: BILLING,
  requirementId: SEND_RECEIPT,
};
export const mockupCitation = { itemId: MOCKUP, part: "CONTENT", snapshot };

export const checkedItems = (...citations: object[]) =>
  JSON.stringify({ citations });

export const testTypeDefinition: WorkItemTypeDefinitionDto = {
  key: "TEST",
  name: "Test",
  role: "work-item",
  sections: [
    { key: "steps", label: "Steps" },
    {
      key: "requirements",
      label: "What this Test checks",
      kind: "json",
      schemaRef: "#/components/schemas/TestRequirementCitations",
    },
  ],
  statuses: legacyStatuses([]),
};

const feature = (
  id: string,
  name: string,
  requirementId: string,
  statement: string,
) =>
  [
    id,
    {
      status: "ready",
      data: {
        id,
        name,
        sections: [
          {
            key: "requirements",
            materializedMarkdown: JSON.stringify({
              records: [
                {
                  id: requirementId,
                  statement,
                  designedBy: [],
                  fulfilledBy: [],
                  contracts: [],
                },
              ],
            }),
          },
        ],
      },
    } as unknown as FeatureContentEntry,
  ] as const;

/** What the Feature, name and Diagram reads return for the entries above. */
export const featureContent = () => ({
  entries: new Map([
    feature(CHECKOUT, "Checkout", PAY_BY_CARD, "A shopper can pay by card"),
    feature(BILLING, "Billing", SEND_RECEIPT, "A receipt is emailed"),
  ]),
  retry: () => Promise.resolve(),
});
export const entityNames = () => ({
  names: new Map([[`TASK:${MOCKUP}`, "Payment screen"]]),
  isLoading: false,
  error: null,
});
