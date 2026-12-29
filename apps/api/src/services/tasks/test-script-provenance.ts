import type { Prisma } from '@prisma/client';
import { z } from 'zod';

const script = z.object({
  path: z.string().min(1),
  /** Absent when the script that ran was not saved to a branch. */
  commit: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)
    .optional(),
  testVersion: z.string().datetime({ offset: true }),
  wordingFingerprint: z
    .string()
    .regex(/^sha256:[0-9a-f]{64}$/)
    .optional(),
});
const reportSource = z.object({
  script: z.unknown().optional(),
  summary: z.string().optional(),
});

/** Older Test reports kept the same committed script reference on their last summary line. */
export function readRecordedTestScript(payload: Prisma.JsonValue) {
  const report = reportSource.safeParse(payload);
  if (!report.success) {
    return undefined;
  }
  if (report.data.script !== undefined) {
    const parsed = script.safeParse(report.data.script);
    return parsed.success ? parsed.data : undefined;
  }
  const legacy =
    /(?:^|\n)Script: (.+) at ([a-f0-9]{40}|[a-f0-9]{64}) \(Test version ([^)]+)\)\.$/s.exec(
      report.data.summary ?? '',
    );
  if (!legacy) {
    return undefined;
  }
  const parsed = script.safeParse({
    path: legacy[1],
    commit: legacy[2],
    testVersion: legacy[3],
  });
  return parsed.success ? parsed.data : undefined;
}

/** An untouched section still has its source wording even if the Test was renamed. */
export function legacyScriptMatchesWording(
  sections: ReadonlyArray<{ key: string; updatedAt: Date }>,
  sourceVersion: string,
): boolean {
  const captured = Date.parse(sourceVersion);
  const hasSourceWording = ['steps', 'expectedOutcome'].every((key) =>
    sections.some((section) => section.key === key),
  );
  return (
    hasSourceWording &&
    sections.every((section) => section.updatedAt.getTime() <= captured)
  );
}
