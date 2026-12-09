/**
 * GitHub's issue object as both `issues` webhooks and `issues.get` return it, with the
 * fields we ignore left in so parsing is exercised against a populated payload.
 */
export const openedIssuePayload = {
  url: 'https://api.github.com/repos/acme/widgets/issues/31',
  repository_url: 'https://api.github.com/repos/acme/widgets',
  html_url: 'https://github.com/acme/widgets/issues/31',
  id: 2456789012,
  node_id: 'I_kwDOA1b2c86SaQxU',
  number: 31,
  title: 'Retries never back off',
  user: { login: 'octocat', id: 583231, type: 'User', site_admin: false },
  labels: [
    { id: 208045946, name: 'bug', color: 'd73a4a', default: true },
    { id: 208045947, name: 'needs triage', color: 'ededed', default: false },
  ],
  state: 'open',
  state_reason: null,
  locked: false,
  assignee: { login: 'hubot', id: 480938, type: 'User' },
  assignees: [{ login: 'hubot', id: 480938, type: 'User' }],
  milestone: null,
  comments: 2,
  created_at: '2026-11-20T10:00:00Z',
  updated_at: '2026-11-21T10:00:00Z',
  closed_at: null,
  author_association: 'CONTRIBUTOR',
  active_lock_reason: null,
  body: 'The worker retries in a tight loop.',
  reactions: { total_count: 1, '+1': 1 },
};

/** An `issues` webhook delivery body for the issue above. */
export const issuesWebhookPayload = (
  action: string,
  issue: Record<string, unknown> = openedIssuePayload,
) => ({
  action,
  issue,
  repository: {
    id: 56789,
    node_id: 'R_kgDOA1b2cw',
    name: 'widgets',
    full_name: 'acme/widgets',
    private: true,
    owner: { login: 'acme', id: 9919, type: 'Organization' as const },
    html_url: 'https://github.com/acme/widgets',
    clone_url: 'https://github.com/acme/widgets.git',
    ssh_url: 'git@github.com:acme/widgets.git',
  },
  sender: { login: 'octocat', id: 583231, type: 'User' as const },
});
