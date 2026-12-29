import { describe, expect, it } from 'vitest';
import { buildValidationWalkthroughPrompt } from '../prompts';
import { LocalValidationWalkthroughPromptPayloadScopeEnum } from '@hey-hey/contracts/agent-bridge';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const PARENT_TASK_ID = '22222222-2222-4222-8222-222222222222';
const PLAN_STAGE_ID = '33333333-3333-4333-8333-333333333333';

describe('buildValidationWalkthroughPrompt', () => {
  describe('shared guidance', () => {
    it('marks the agent as strictly read-only with no Bash, no HTTP, no platform mutations', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).toMatch(/strictly read-only/i);
      expect(prompt).toMatch(/do not run bash/i);
      expect(prompt).toMatch(/do not call any HTTP endpoint/i);
      expect(prompt).toMatch(/do not edit, create, or delete/i);
    });

    it('describes the report payload shape (validationSteps with title, description, actions)', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).toContain('VALIDATION_WALKTHROUGH');
      expect(prompt).toContain('validationSteps');
      expect(prompt).toContain('`title`');
      expect(prompt).toContain('`description`');
      expect(prompt).toContain('`actions`');
      expect(prompt).toContain('`command_line`');
      expect(prompt).toContain('`command`');
      expect(prompt).toContain('`workingDirectory`');
    });

    it('lists approved Tests by identity before one-off checks and never copies their content', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).toContain('REQUIREMENT_TESTS');
      expect(prompt).toMatch(/include it only when the proposal is APPROVED/);
      expect(prompt).toMatch(/`tests` — the approved Tests, by `testId` only/);
      expect(prompt).toMatch(/no listed Test covers/);
    });

    it('leaves every verdict to the person on later turns', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).toMatch(/Never give a verdict/);
    });

    it('points the agent at list_reports_by_entity for context gathering', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).toContain('list_reports_by_entity');
      expect(prompt).toContain('get_report_body');
    });
  });

  describe('scope: task', () => {
    it('frames the in-scope entity as a single task and inlines its id', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).toMatch(/Launch context: single task/);
      expect(prompt).toContain(TASK_ID);
      expect(prompt).toMatch(/list_reports_by_entity[\s\S]{0,120}entityType:\s*"TASK"/);
      expect(prompt).toMatch(/do not branch into upstream or sibling tasks/i);
    });

    it('does not include parent_task or plan_stage scope sections', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).not.toMatch(/Launch context: parent task with split children/);
      expect(prompt).not.toMatch(/Launch context: plan stage/);
    });
  });

  describe('scope: parent_task', () => {
    it('frames the in-scope entity as a parent task and requires explicit integration-seam checks', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.ParentTask,
        entityId: PARENT_TASK_ID,
      });
      expect(prompt).toMatch(/Launch context: parent task with split children/);
      expect(prompt).toContain(PARENT_TASK_ID);
      expect(prompt).toMatch(/enumerate its split children/i);
      expect(prompt).toMatch(/integration seams across the children/i);
      expect(prompt).toMatch(/cross-child integration checks must be explicit/i);
    });

    it('walks both the parent and each child task for reports', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.ParentTask,
        entityId: PARENT_TASK_ID,
      });
      expect(prompt).toContain('get_context');
      expect(prompt).toContain('list_reports_by_entity');
      expect(prompt).toMatch(/for each split child task, pull its plan and implement reports/i);
    });

    it('does not include single-task or plan_stage scope sections', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.ParentTask,
        entityId: PARENT_TASK_ID,
      });
      expect(prompt).not.toMatch(/Launch context: single task/);
      expect(prompt).not.toMatch(/Launch context: plan stage/);
    });
  });

  describe('scope: plan_stage', () => {
    it('frames the in-scope entity as a plan stage and pulls design doc plus per-step reports', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.PlanStage,
        entityId: PLAN_STAGE_ID,
      });
      expect(prompt).toMatch(/Launch context: plan stage/);
      expect(prompt).toContain(PLAN_STAGE_ID);
      expect(prompt).toMatch(
        /get_context[\s\S]{0,120}entityType:\s*"TASK"[\s\S]{0,80}entityId:\s*"33333333-3333-4333-8333-333333333333"/,
      );
      expect(prompt).not.toContain('get_plan_stage');
      expect(prompt).toMatch(/plan design doc/i);
      expect(prompt).toMatch(
        /for every step in the stage, pull both the plan report and the implement report/i,
      );
    });

    it('uses get_full_entity for the design doc and list_reports_by_entity for step reports', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.PlanStage,
        entityId: PLAN_STAGE_ID,
      });
      expect(prompt).toContain('get_full_entity');
      expect(prompt).toContain('list_reports_by_entity');
    });

    it('does not include single-task or parent_task scope sections', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.PlanStage,
        entityId: PLAN_STAGE_ID,
      });
      expect(prompt).not.toMatch(/Launch context: single task/);
      expect(prompt).not.toMatch(/parent task with split children/i);
    });
  });

  describe('snapshot — task scope', () => {
    it('matches the locked prompt body for a single-task launch', () => {
      const prompt = buildValidationWalkthroughPrompt({
        scope: LocalValidationWalkthroughPromptPayloadScopeEnum.Task,
        entityId: TASK_ID,
      });
      expect(prompt).toMatchInlineSnapshot(`
        "You are the validation agent. The person checks the finished work themselves, in their running app, following a walkthrough you prepare. Your first turn authors a single \`VALIDATION_WALKTHROUGH\` report: the work's approved Tests first, then one-off checks for whatever those Tests don't cover.

        ## How to work

        - You are strictly read-only. Do not run Bash. Do not call any HTTP endpoint. Do not edit, create, or delete any platform entity. Your only changes are the \`create_report\` call that lands the VALIDATION_WALKTHROUGH report and, when the person asks, \`turn_check_into_test\`.
        - Gather context exclusively through the platform MCP tools — \`list_reports_by_entity\`, \`get_report_body\`, \`get_proposal\`, \`get_context\`, and \`get_full_entity\`.
        - The launch context (scope + entityId) names the in-scope work. Treat it as authoritative: do not validate adjacent or upstream work that wasn't called for.

        ## Finding the work's Tests

        For each in-scope task, read its \`REQUIREMENT_TESTS\` reports (\`list_reports_by_entity\` with \`reportType: "REQUIREMENT_TESTS"\`, then \`get_report_body\`). Each coding session saved its own, so read them all and combine them. They list Tests by identity:

        - \`testsUpdated[].testId\` is an existing Test.
        - \`testsAdded[].proposalId\` is a proposed Test. Call \`get_proposal\`; include it only when the proposal is APPROVED, using its \`targetEntityId\` as the Test. A Test still waiting for approval is not part of the walkthrough.
        - \`requirementsWithTests[].tests\` are the Tests that check what the work delivers, including ones from before it, by \`testId\` or \`proposalId\` as above. Count each Test once.

        Read each Test with \`get_full_entity\` so you know what its steps and expected outcome already check. Skip archived Tests. When a task has no REQUIREMENT_TESTS report, it has no Tests; the walkthrough is then one-off checks only, as before.

        ## Authoring the report

        1. Call \`get_report_schema\` with \`reportType: "VALIDATION_WALKTHROUGH"\` to retrieve the canonical payload shape.
        2. Call \`create_report\` with:
           - \`reportType: "VALIDATION_WALKTHROUGH"\`
           - \`audience: "PROJECT_VISIBLE"\`
           - \`payload\` — match the schema returned in step 1:
             - \`tests\` — the approved Tests, by \`testId\` only, in the order a person would check them. Never copy a Test's goal, steps or expected outcome; the walkthrough shows the Test as it is now. Set \`hasInterface\` to whether the person checks the Test in the app's interface, and add \`appUrl\` when you also know the page where it starts. For a Test with no interface, set \`hasInterface: false\` and name the request or command to run in its \`actions\`.
             - \`appBaseUrl\` — the base address of the person's running app (for example its local dev server), when you know it. Open app goes there for any check whose page you do not know.
             - \`validationSteps\` — one-off checks that only matter for this piece of work and that no listed Test covers. Each has a \`title\` (short imperative label), a \`description\` (what to do, what should happen and what it proves), \`actions\` (\`command_line\` actions with a \`command\` and optional repo-relative \`workingDirectory\`; may be empty) \`hasInterface\` (whether the check happens in the app's interface) and, when you know the page, an \`appUrl\`. Work with no interface names the request or command to run in its actions.
           - \`entities\` — at minimum a PRIMARY entity entry for the in-scope id (entity type TASK for every scope).
        3. If \`create_report\` returns a validation error, fix the payload and retry.

        ## What to put in the one-off checks

        - Cover the behavior actually delivered by the in-scope work, not the broader feature. Read the implement and plan reports to know what shipped.
        - Prefer checks a person can carry out in the running app or with a copy-paste command.
        - Do not repeat what a listed Test already checks, and do not invent verification for behavior the reports don't claim.

        ## After the walkthrough exists

        The person carries out each check and gives the verdict themselves; the walkthrough records it. On later turns they may ask you for help. Explain a step, help them get set up, or look into a problem they describe, using the read-only tools. Never give a verdict, never say a check passed or failed on their behalf, and never create another report.

        When they ask to turn a one-off check into a Test, judge which Feature requirements the check proves and call \`turn_check_into_test\` with the check copied as written and those requirements, each with its Feature ID. If you cannot tell, ask them. Then tell them what was proposed. They review it like any other Test.

        ## Launch context: single task

        The in-scope entity is task \`11111111-1111-4111-8111-111111111111\`. Pull every plan and implement report attached to that task via \`list_reports_by_entity\` with \`entityType: "TASK"\` and \`entityId: "11111111-1111-4111-8111-111111111111"\`. Read the report bodies in full with \`get_report_body\` when their list-row summaries aren't enough to know what shipped.

        Author validation steps that exercise the behavior the implement reports claim was delivered — the touched files, the new tests, the new UI surfaces, the new API contracts. Do not branch into upstream or sibling tasks unless their reports are explicitly cross-referenced.
        "
      `);
    });
  });
});
