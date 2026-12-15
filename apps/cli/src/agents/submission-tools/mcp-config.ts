/**
 * Builds the `mcpServers` entry + `allowedTools` list for a handler's
 * submission tools. Wired into the Claude session runner so the agent sees
 * the tools as `mcp__heyhey-submission-tools__<tool-name>`.
 */

import { HEY_HEY_SUBMISSION_SERVER, qualifyHeyHeyToolName } from '../hey-hey-tool-pre-approval';
import type { SubmissionToolDeclaration } from './types';

const SUBMISSION_TOOLS_MCP_NAME = HEY_HEY_SUBMISSION_SERVER;

export interface SubmissionToolsMcpConfig {
  serverName: string;
  serverEntry: { type: 'http'; url: string };
  allowedTools: string[];
}

export interface BuildSubmissionToolsMcpConfigInput {
  /** Token returned by `submissionToolRegistry.register`. */
  token: string;
  /**
   * Base URL of the local HTTP server hosting the MCP endpoint. Typically
   * `http://127.0.0.1:<cliPort>`.
   */
  cliBaseUrl: string;
  tools: ReadonlyArray<SubmissionToolDeclaration>;
}

export const buildSubmissionToolsMcpConfig = (
  input: BuildSubmissionToolsMcpConfigInput,
): SubmissionToolsMcpConfig => {
  const url = `${input.cliBaseUrl.replace(/\/$/u, '')}/mcp/submission-tools/${input.token}`;
  return {
    serverName: SUBMISSION_TOOLS_MCP_NAME,
    serverEntry: { type: 'http', url },
    allowedTools: input.tools.map((tool) =>
      qualifyHeyHeyToolName(HEY_HEY_SUBMISSION_SERVER, tool.name),
    ),
  };
};

/**
 * The longest single call any of these tools may take, or null when none waits on long work.
 * Providers raise their MCP tool-call timeout to this so a waiting tool is not cut off early.
 */
export const longestSubmissionToolDurationMs = (
  tools: ReadonlyArray<SubmissionToolDeclaration>,
): number | null => {
  const longest = Math.max(0, ...tools.map((tool) => tool.maxDurationMs ?? 0));
  return longest > 0 ? longest : null;
};

const SUBMISSION_TOOLS_MCP_SERVER_NAME = SUBMISSION_TOOLS_MCP_NAME;
