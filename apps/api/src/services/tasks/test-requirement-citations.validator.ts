import { z } from 'zod';
import type { TestRequirementCitations } from '@hey-hey/contracts/api/models';

export const TEST_REQUIREMENT_CITATIONS_SCHEMA_REF =
  '#/components/schemas/TestRequirementCitations';

const citationSchema = z
  .object({
    featureId: z.string().uuid(),
    requirementId: z.string().uuid(),
  })
  .strict();

const citationsSchema: z.ZodType<TestRequirementCitations> = z
  .object({ citations: z.array(citationSchema) })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.citations.forEach((citation, index) => {
      const key = `${citation.featureId}:${citation.requirementId}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['citations', index],
          message: 'requirement is cited more than once',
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
