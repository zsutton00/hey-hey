import type { WorkItemType } from '@prisma/client';
import {
  WorkItemTypeEffectiveSource,
  WorkItemTypeLifecycleStatus,
} from '@hey-hey/contracts/api/models';
import { InMemoryMessageBus } from '../../../core/events/in-memory-message-bus.service';
import type { PrismaService } from '../../../prisma/prisma.service';
import { buildBuiltInWorkItemTypeRows } from '../../../../test/setup/work-item-type-registry.fixture';
import {
  shippedTaskMonitorKind,
  shippedTestMonitorKind,
} from '../../../../test/setup/shipped-task-monitor-kind';
import { WorkItemTypeRegistryService } from '../work-item-type-registry.service';
import { monitorKindPolicyIssues } from '../task-monitor-kind';

const CANONICAL_PROJECT = 'proj-canonical';
const NO_KIND_OVERRIDE_PROJECT = 'proj-no-kind-override';
const PRE_POLICY_OVERRIDE_PROJECT = 'proj-pre-policy-override';
const DIRECT_OVERRIDE_PROJECT = 'proj-direct-override';
const LEGACY_DIRECT_PROJECT = 'proj-legacy-direct';
const HALF_DECLARED_OVERRIDE_PROJECT = 'proj-half-declared-override';
const TWO_KIND_OVERRIDE_PROJECT = 'proj-two-kind-override';
const INVALID_SETUP_PROJECT = 'proj-invalid-setup';

const shipped = shippedTaskMonitorKind();

/** What the registry fills into any declared kind that omits it. */
const filledFromTask = {
  allowAddingAfterStart: false,
  display: shipped['display'],
};

/** The kind an override saved before policies existed: restrictions only, narrowed. */
const prePolicyKind = {
  key: 'narrowed',
  allowedNodeTypes: ['STANDARD'],
  allowedLaunchMethods: ['quick'],
  allowedRuntimeProviders: ['codex'],
  allowedReasoningEfforts: ['high'],
};

/** A complete, deliberately non-Task configuration. */
const directKind = {
  ...prePolicyKind,
  key: 'requirement-check',
  acceptance: { type: 'NO_STATUS_CHANGE' },
  allowedNodeTypes: ['BUG'],
  start: { type: 'NO_STATUS_CHANGE' },
  done: { type: 'NORMALIZED_RESULT' },
  supervision: { type: 'DIRECT_ACCEPTANCE' },
  setupSettings: [{ setting: 'guidance', required: false }],
};

/** The direct kind with its start policy omitted, for the registry to fill. */
const {
  acceptance: _legacyAcceptance,
  setupSettings: _legacySetup,
  ...legacyDirectKind
} = directKind;

const { start: _directStart, ...directKindWithoutStart } = directKind;

/** Declares direct acceptance but omits done, so canonical item-status done would pair with it. */
const halfDeclaredKind = {
  ...prePolicyKind,
  key: 'half-declared',
  supervision: { type: 'DIRECT_ACCEPTANCE' },
};

async function registryWithMonitorOverrides() {
  const globalRows = buildBuiltInWorkItemTypeRows();
  const globalMonitor = globalRows.find(
    (row) => row.typeKey === 'TASK_MONITOR',
  )!;
  const { monitorKinds: _canonicalKinds, ...capabilitiesWithoutKinds } =
    globalMonitor.capabilities as Record<string, unknown>;
  const override = (projectId: string, monitorKinds?: unknown[]) =>
    ({
      ...globalMonitor,
      id: `override-${projectId}`,
      isSystem: false,
      projectId,
      capabilities:
        monitorKinds === undefined
          ? capabilitiesWithoutKinds
          : { ...capabilitiesWithoutKinds, monitorKinds },
    }) as unknown as WorkItemType;
  const projectRows = [
    override(NO_KIND_OVERRIDE_PROJECT),
    override(PRE_POLICY_OVERRIDE_PROJECT, [prePolicyKind]),
    override(DIRECT_OVERRIDE_PROJECT, [directKind]),
    override(LEGACY_DIRECT_PROJECT, [legacyDirectKind]),
    override(HALF_DECLARED_OVERRIDE_PROJECT, [halfDeclaredKind]),
    override(TWO_KIND_OVERRIDE_PROJECT, [
      prePolicyKind,
      directKindWithoutStart,
    ]),
    override(INVALID_SETUP_PROJECT, [
      prePolicyKind,
      { ...directKind, setupSettings: [{ setting: 'review', required: true }] },
      { ...directKind, key: 'explicitly-empty', setupSettings: [] },
    ]),
  ];
  const prisma = {
    project: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          [
            CANONICAL_PROJECT,
            NO_KIND_OVERRIDE_PROJECT,
            PRE_POLICY_OVERRIDE_PROJECT,
            DIRECT_OVERRIDE_PROJECT,
            LEGACY_DIRECT_PROJECT,
            HALF_DECLARED_OVERRIDE_PROJECT,
            TWO_KIND_OVERRIDE_PROJECT,
            INVALID_SETUP_PROJECT,
          ].map((id) => ({ id })),
        ),
    },
    workItemType: { findMany: jest.fn().mockResolvedValue(projectRows) },
    workItemTypeTemplate: { findMany: jest.fn().mockResolvedValue(globalRows) },
  } as unknown as PrismaService;
  const registry = new WorkItemTypeRegistryService(
    prisma,
    new InMemoryMessageBus(),
  );
  await registry.refresh();
  return registry;
}

/** The effective kinds the project's TASK_MONITOR type declares. */
function effectiveKinds(
  registry: WorkItemTypeRegistryService,
  projectId: string,
) {
  return effective(registry, projectId)?.definition.capabilities?.monitorKinds;
}

/** The project's single effective kind, for projects that declare one. */
function onlyKind(registry: WorkItemTypeRegistryService, projectId: string) {
  const kinds = effectiveKinds(registry, projectId);
  expect(kinds).toHaveLength(1);
  return kinds![0]!;
}

/** The canonical definition's first kind, the shipped Task kind. */
function canonicalTaskKind(registry: WorkItemTypeRegistryService) {
  return effectiveKinds(registry, CANONICAL_PROJECT)![0]!;
}

function effective(registry: WorkItemTypeRegistryService, projectId: string) {
  const detail = registry.getDefinition(projectId, 'TASK_MONITOR');
  const listed = registry
    .getDefinitions(projectId)
    .find((summary) => summary.definition.key === 'TASK_MONITOR');
  expect(listed).toEqual(detail);
  return detail;
}

/** Keys of the project's active types whose role is `work-item`. */
function workItemRoleTypeKeys(
  registry: WorkItemTypeRegistryService,
  projectId: string,
) {
  return registry
    .getDefinitions(projectId, WorkItemTypeLifecycleStatus.Active)
    .filter((summary) => summary.definition.role === 'work-item')
    .map((summary) => summary.definition.key);
}

describe('Task kind allowed node types by role', () => {
  it('allows every active work-item-role type, hides the role field, and keeps keys-only overrides as declared', async () => {
    const registry = await registryWithMonitorOverrides();
    const taskKind = canonicalTaskKind(registry);
    const keys = workItemRoleTypeKeys(registry, CANONICAL_PROJECT);

    expect(keys).toEqual(expect.arrayContaining(['STANDARD', 'BUG']));
    expect(keys).not.toContain('CONTRACT');
    expect(taskKind.allowedNodeTypes).toEqual(keys);
    // Released CLIs parse kinds strictly: the role field is never sent.
    expect(taskKind).not.toHaveProperty('allowedNodeRoles');
    expect(
      onlyKind(registry, PRE_POLICY_OVERRIDE_PROJECT).allowedNodeTypes,
    ).toEqual(['STANDARD']);
  });
});

describe('effective monitor kind for the TASK_MONITOR type', () => {
  it('publishes the Task kind and its policies on the canonical definition', async () => {
    const registry = await registryWithMonitorOverrides();
    const canonical = effective(registry, CANONICAL_PROJECT);

    expect(canonical?.effectiveSource).toBe(
      WorkItemTypeEffectiveSource.Canonical,
    );
    expect(canonical?.definition.capabilities?.monitorKinds).toEqual([
      {
        key: 'task',
        acceptance: { type: 'COMPLETE_ITEM' },
        allowedNodeTypes: workItemRoleTypeKeys(registry, CANONICAL_PROJECT),
        allowedLaunchMethods: ['plan', 'open', 'quick'],
        allowedRuntimeProviders: shipped['allowedRuntimeProviders'],
        allowedReasoningEfforts: shipped['allowedReasoningEfforts'],
        start: { type: 'STATUS_TRANSITION', status: 'ACTIVE' },
        done: { type: 'ITEM_STATUS', status: 'COMPLETED' },
        supervision: { type: 'COORDINATOR_REVIEW' },
        setupSettings: shipped.setupSettings,
        ...filledFromTask,
      },
      shippedTestMonitorKind(),
    ]);
    expect(
      canonical?.definition.capabilities?.monitorKinds?.flatMap(
        monitorKindPolicyIssues,
      ),
    ).toEqual([]);
  });

  it('resolves an override that predates kinds to the canonical Task kind', async () => {
    const registry = await registryWithMonitorOverrides();
    const override = effective(registry, NO_KIND_OVERRIDE_PROJECT);

    expect(override?.effectiveSource).toBe(
      WorkItemTypeEffectiveSource.CanonicalOverride,
    );
    expect(override?.definition.capabilities?.monitorKinds).toEqual(
      effectiveKinds(registry, CANONICAL_PROJECT),
    );
    expect(override?.definition.capabilities?.requiresParent).toBe(true);
  });

  it('keeps an override kind that predates policies and fills only its omitted policies', async () => {
    const registry = await registryWithMonitorOverrides();

    expect(onlyKind(registry, PRE_POLICY_OVERRIDE_PROJECT)).toEqual({
      ...prePolicyKind,
      start: shipped['start'],
      done: shipped['done'],
      supervision: shipped['supervision'],
      acceptance: shipped['acceptance'],
      setupSettings: shipped.setupSettings,
      ...filledFromTask,
    });
  });

  it('completes legacy normalized-result overrides centrally without changing explicit policies', async () => {
    const registry = await registryWithMonitorOverrides();
    const kind = onlyKind(registry, LEGACY_DIRECT_PROJECT);
    expect(kind).toMatchObject({
      ...directKind,
      setupSettings: shipped.setupSettings.filter(
        ({ setting }) =>
          !setting.startsWith('coordinator') &&
          !setting.startsWith('reviewer') &&
          setting !== 'review',
      ),
    });
    expect(monitorKindPolicyIssues(kind)).toEqual([]);
  });

  it('honors a complete non-Task configuration exactly as declared', async () => {
    const registry = await registryWithMonitorOverrides();
    const kind = onlyKind(registry, DIRECT_OVERRIDE_PROJECT);

    expect(kind).toEqual({ ...directKind, ...filledFromTask });
    expect(monitorKindPolicyIssues(kind)).toEqual([]);
  });

  it('reports a declared policy that cannot pair with an inherited one, without blocking other projects', async () => {
    const registry = await registryWithMonitorOverrides();
    const kind = onlyKind(registry, HALF_DECLARED_OVERRIDE_PROJECT);

    expect(kind.done).toEqual(shipped['done']);
    expect(monitorKindPolicyIssues(kind)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('DIRECT_ACCEPTANCE requires NORMALIZED_RESULT'),
      ]),
    );
    expect(monitorKindPolicyIssues(canonicalTaskKind(registry))).toEqual([]);
  });

  it('fills omitted policies separately for each declared kind from the canonical Task kind', async () => {
    const registry = await registryWithMonitorOverrides();
    const kinds = effectiveKinds(registry, TWO_KIND_OVERRIDE_PROJECT);

    expect(kinds).toEqual([
      {
        ...prePolicyKind,
        start: shipped['start'],
        done: shipped['done'],
        supervision: shipped['supervision'],
        acceptance: shipped['acceptance'],
        setupSettings: shipped.setupSettings,
        ...filledFromTask,
      },
      { ...directKind, start: shipped['start'], ...filledFromTask },
    ]);
    expect(monitorKindPolicyIssues(kinds![0]!)).toEqual([]);
    expect(monitorKindPolicyIssues(kinds![1]!)).toEqual([
      expect.stringContaining('NO_STATUS_CHANGE start'),
    ]);
  });

  it('isolates an invalid stored kind while keeping inherited and explicitly empty setup declarations', async () => {
    const registry = await registryWithMonitorOverrides();

    expect(effectiveKinds(registry, INVALID_SETUP_PROJECT)).toMatchObject([
      { key: 'narrowed', setupSettings: shipped.setupSettings },
      { key: 'explicitly-empty', setupSettings: [] },
    ]);
    expect(canonicalTaskKind(registry).key).toBe('task');
  });
});
