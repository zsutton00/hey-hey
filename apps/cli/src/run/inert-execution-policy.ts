/** Unknown tools are refused until their effects have been reviewed for inert execution. */
const INERT_SAFE_TOOLS: ReadonlySet<string> = new Set([
  'get_context',
  'get_edges',
  'get_full_entity',
  // A read whose only side effect is a private local file removed with the Run.
  'get_section_asset',
  'get_diagram',
  'get_proposal',
  'get_report_body',
  'get_report_schema',
  'list_reports_by_entity',
  'get_changes',
  'list_features',
  'get_recently_viewed',
  'get_recently',
  'get_feature_sync_context',
  'get_work_item_type',
  'get_work_item_type_guidance_batch',
  'get_tool_guidance',
  'get_authoring_guidance',
  'get_future_revision',
  'get_proposal_group_authoring_snapshot',
  'unified_search',
  'get_entity_identities',
  'unified_search_batch',
  'create_work_item',
  'edit_work_item',
  'create_design_doc',
  'edit_design_doc',
  'create_plan',
  'create_plan_from_existing_tasks',
  'create_work_item_type',
  'edit_work_item_type',
  'start_proposal_group',
  'replace_proposal_group_prerequisites',
  'remove_proposal_group_member',
  'finalize_proposal_group',
]);

export const filterInertPlatformTools = (shortNames: readonly string[]): string[] =>
  shortNames.filter((name) => INERT_SAFE_TOOLS.has(name));

export const isInertPlatformToolAllowed = (shortName: string): boolean =>
  INERT_SAFE_TOOLS.has(shortName);

const INERT_SAFE_BUILTINS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'ToolSearch']);

/**
 * File-writing and shell built-ins an inert Run may use only when it is bound
 * to a workspace directory; the Sandbox write boundary confines them to it.
 * An unbound inert Run stays read-only with no shell.
 */
export const INERT_WORKSPACE_WRITE_BUILTINS: readonly string[] = [
  'Bash',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
];

export const filterInertBuiltinTools = (
  names: readonly string[],
  options: { workspaceBound?: boolean } = {},
): string[] => {
  const safe = names.filter((name) => INERT_SAFE_BUILTINS.has(name));
  if (options.workspaceBound !== true) {
    return safe;
  }

  return Array.from(new Set([...safe, ...INERT_WORKSPACE_WRITE_BUILTINS]));
};

// Local submission tools whose effects are already inert or safe by construction:
// - report tools save through CreateReportProxy, which stamps the Run's inert flag;
// - run_subagents children inherit the inert session and this same policy;
// - suggest_feature_verification only raises a request awaiting user approval;
// - search_session only reads messages, and submit_session_name renames the Run's own conversation.
// Tools that write the live graph directly (edges, hints) have no output to stamp and stay out.
const INERT_SAFE_SUBMISSIONS = new Set([
  'create_report',
  'create_coding_research',
  'create_phase_grounding',
  'create_commit_report',
  'run_subagents',
  'suggest_feature_verification',
  'search_session',
  'submit_session_name',
  'submit_eval_assessment',
  'read_requirement_tests',
]);

export const isInertSubmissionToolAllowed = (name: string): boolean =>
  INERT_SAFE_SUBMISSIONS.has(name);
