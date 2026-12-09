import { describe, expect, it } from 'vitest';
import { buildReviewPrompt } from '../prompts/review';
describe('shared Review explanation prompt', () => {
  it('keeps the complete prompt stable without prerequisite messages or reports', () => {
    expect(buildReviewPrompt({ touchedFiles: [] })).toMatchSnapshot();
  });

  it('leaves the user only unperformable checks in a Review a Task Monitor requested', () => {
    const prompt = buildReviewPrompt({ touchedFiles: [] });

    expect(prompt).toContain(
      'When the request says a Task Monitor requested this Review, only a check this environment cannot perform is left for the user',
    );
    expect(prompt).toContain(
      'A failed check, or a runnable check the session skipped, is instead a finding',
    );
  });

  it('asks for a V2 flow walkthrough of changed parts with bridges and separate supporting changes', () => {
    const prompt = buildReviewPrompt({ touchedFiles: [] });

    expect(prompt).toContain('CHANGE_WALKTHROUGH report with `schemaVersion: 2`');
    expect(prompt).toContain('Only changed parts are steps.');
    expect(prompt).toContain("summarize them in the later step's `bridgeBefore`");
    expect(prompt).toContain('Put them in `supportingChanges`');
    expect(prompt).toContain('Never match on similar names or a plausible-looking diagram');
    expect(prompt).toContain('such a step stays in the flow exactly as it would otherwise');
    expect(prompt).toContain(
      'findings, questions and recommended corrections or decisions belong in the REVIEW report',
    );
    expect(prompt).not.toContain('`parts`');
  });
});
