import { z } from 'zod';
import {
  TestCheckedItemPart,
  type TestCheckedItem,
  type TestRequirementCitations,
} from '@hey-hey/contracts/api/models';

export const TEST_REQUIREMENT_CITATIONS_SCHEMA_REF =
  '#/components/schemas/TestRequirementCitations';

const snapshotSchema = z
  .object({
    fingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    takenAt: z.string().datetime({ offset: true }),
  })
  .strict();

const requirementCitationSchema = z
  .object({
    featureId: z.string().uuid(),
    requirementId: z.string().uuid(),
    snapshot: snapshotSchema.optional(),
  })
  .strict();

const itemCitationSchema = z
  .object({
    itemId: z.string().uuid(),
    part: z.nativeEnum(TestCheckedItemPart),
    snapshot: snapshotSchema.optional(),
  })
  .strict();

const checkedItemSchema = z.union([
  requirementCitationSchema,
  itemCitationSchema,
]);

function entryKey(entry: TestCheckedItem): string {
  return 'requirementId' in entry
    ? `requirement:${entry.featureId}:${entry.requirementId}`
    : `item:${entry.itemId}:${entry.part}`;
}

const citationsSchema: z.ZodType<TestRequirementCitations> = z
  .object({ citations: z.array(checkedItemSchema) })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.citations.forEach((entry, index) => {
      const key = entryKey(entry);
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['citations', index],
          message: 'item is listed more than once',
        });
      }
      seen.add(key);
    });
  });

export type TestRequirementCitationsValidationResult =
  | { success: true; value: TestRequirementCitations; canonicalContent: string }
  | { success: false; message: string };

export function validateTestRequirementCitationsContent(
  content: unknown,
): TestRequirementCitationsValidationResult {
  let value = content;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { success: false, message: 'root: content must be valid JSON' };
    }
  }

  const result = citationsSchema.safeParse(value);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    return { success: false, message };
  }

  return {
    success: true,
    value: result.data,
    canonicalContent: JSON.stringify(result.data),
  };
}
