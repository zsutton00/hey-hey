import { SessionPreparationError } from './preparation-failure';
import { ProjectAssistantPreparationError } from '../agents/project-assistant/nearest-parent-feature';
import { AgentSessionRunnerError } from '../agents/providers/session-runner';
import { LocalAgentApiError } from '../shared/agent-bridge-contract/errors';
import {
  CommitGitError,
  CommitReportError,
  CommitValidationError,
} from '../agents/commit/commit-git-error';
import { ReviewReportMissingError } from '../agents/review-subagent/review-report-missing-error';

const explanations = {
  SCHEMA_INVALID:
    'This message could not start because the request was invalid. Update the CLI, then send your message again.',
  AUTHORIZATION_REJECTED:
    'The session could not authorize the request. Reconnect the CLI and check that you are signed in to your provider, then send your message again.',
  OPERATION_FINGERPRINT_MISMATCH:
    'This request conflicts with an earlier delivery. Refresh the conversation, then send your message again.',
  STAGE_COUNT_MISSING:
    'Stage review could not start because the agent did not submit the stage count after a retry.',
  EXECUTION_FAILED: 'The session failed while working on your message. Please try again.',
  SERVICE_FOLDER_NOT_BOUND:
    'This session needs a Service folder. Bind its folder on this machine, or start a new session with a Service, then send your message again.',
  INTERNAL_ERROR:
    'The session could not complete because of an unexpected error. Please try again.',
  STARTUP_FAILED:
    'The session could not start because its preparation failed. Check the CLI logs for the cause, then send your message again.',
  STOPPED:
    'This request was stopped before it finished. Send another message when you want to continue.',
  PUBLICATION_FAILED: 'A response was generated but could not be published. Please try again.',
  MODEL_CAPACITY: 'The provider is temporarily at capacity for the selected model. Please retry.',
  CLAUDE_USAGE_LIMIT:
    "Claude's usage limit has been reached. Review your Claude usage settings or choose another provider before retrying.",
  CLAUDE_NOT_SIGNED_IN:
    "Claude Code isn't signed in on this computer. Run `claude` in a terminal and sign in, then send your message again.",
  ATTACHMENT_NOT_FOUND:
    'An attachment is no longer available. Attach the file again, then send your message again.',
  WORKFLOW_NOT_BOUND:
    'Your answer was saved, but this CLI has no workflow for this session to give it to. Reopen the session from the machine that started it.',
  WORKFLOW_STEP_MISMATCH:
    'Your answer was saved, but the workflow has moved past the step it answered. Refresh the conversation and answer the current step.',
} as const;

export type FailureReason = keyof typeof explanations;

/** A Turn failure whose authored message is the cause shown to the user. */
export type AuthoredTurnFailure =
  | CommitGitError
  | CommitReportError
  | CommitValidationError
  | ReviewReportMissingError;

export const isAuthoredTurnFailure = (error: unknown): error is AuthoredTurnFailure =>
  error instanceof CommitGitError ||
  error instanceof CommitReportError ||
  error instanceof CommitValidationError ||
  error instanceof ReviewReportMissingError;

export interface StartupFailureDetails {
  cause?: string | undefined;
  /** The next step; absent when the cause alone has to guide the person. */
  recovery?: string | undefined;
}

/**
 * A safe, user-facing statement of why preparation failed: authored error messages and error
 * codes only, never a raw message from a dependency, which can carry content or credentials.
 */
export function startupFailureDetails(error: unknown): StartupFailureDetails {
  if (error instanceof SessionPreparationError) {
    return { cause: error.message, recovery: error.recovery };
  }
  if (error instanceof ProjectAssistantPreparationError) {
    return { cause: error.message };
  }
  if (error instanceof LocalAgentApiError || error instanceof AgentSessionRunnerError) {
    return { cause: `${error.message} (${error.code})` };
  }
  if (error instanceof Error) {
    return { cause: `Unexpected ${error.name} while preparing the session.` };
  }
  return {};
}

export function failureMessage(
  reason: FailureReason,
  serviceNames: readonly string[] = [],
  details: StartupFailureDetails & { reference?: string | undefined } = {},
): string {
  if (reason === 'EXECUTION_FAILED' && details.cause) {
    return details.cause;
  }
  if (reason === 'STARTUP_FAILED' && details.cause) {
    const lines = [
      'The session could not start because its preparation failed.',
      `**Cause:** ${details.cause.replace(/\.$/, '')}.`,
      ...(details.reference ? [`**Reference:** \`${details.reference}\``] : []),
      details.recovery ?? 'Fix that, then send your message again.',
    ];

    return lines.join('\n\n');
  }
  if (reason === 'SERVICE_FOLDER_NOT_BOUND' && serviceNames.length) {
    return serviceNames
      .map(
        (name) =>
          `Service ${name} isn't bound to a folder on this machine. Bind a folder, then send your message again.`,
      )
      .join('\n\n');
  }
  return explanations[reason];
}
