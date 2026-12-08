import { ReportType } from '@hey-hey/contracts/api/models';
import { REPORT_SCHEMAS } from 'src/mcp/tools/report-schemas.generated';
import {
  ReportPayloadValidationException,
  SCHEMA_BACKED_REPORT_TYPES,
  validateReportPayload,
} from '../report-payload.validation';
import {
  REVIEW_REPORT_V2,
  REVIEW_REPORT_V3,
  REVIEW_REPORT_V4,
  STUB_UUID,
  VALID_PAYLOAD_BY_TYPE,
} from './report-payload.fixtures';
import { projectReportPayload } from './project-report.fixture';

const writtenResearch = {
  reportType: 'CODING_RESEARCH',
  format: 'SUBAGENT_PARENT',
  summary: 'The parent researched the project and wrote this handoff.',
  analysis: 'Findings from the project.\n\n## Uncertainties\n\n- None found.',
};

const decisionV2 = {
  reportType: 'FEATURE_SYNC_DECISION',
  summary: 'Choose how to repair the boundary.',
  decisionGroups: [
    {
      id: 'repair',
      affectedEntities: [
        { entityType: 'feature', entityId: STUB_UUID, title: 'Reports' },
      ],
      title: 'Validate findings',
      summary: 'Choose whether to repair the boundary.',
      choices: [
        { id: 'fix', label: 'Validate reports', isNoChange: false },
        { id: 'keep', label: 'Keep current behavior', isNoChange: true },
      ],
    },
  ],
};

function failureOf(input: Parameters<typeof validateReportPayload>[0]) {
  try {
    validateReportPayload(input);
  } catch (error) {
    if (error instanceof ReportPayloadValidationException) {
      return error.failure;
    }
    throw error;
  }
  throw new Error('Expected the report to be rejected');
}

describe('shared report payload validation', () => {
  it('has a validator and a valid fixture for every generated report type', () => {
    expect([...SCHEMA_BACKED_REPORT_TYPES].sort()).toEqual(
      Object.keys(REPORT_SCHEMAS).sort(),
    );
    expect(Object.keys(VALID_PAYLOAD_BY_TYPE).sort()).toEqual(
      Object.keys(REPORT_SCHEMAS).sort(),
    );
  });

  it('covers every public report type, so a new type cannot bypass validation', () => {
    expect([...SCHEMA_BACKED_REPORT_TYPES].sort()).toEqual(
      Object.values(ReportType).sort(),
    );
  });

  it.each(Object.entries(VALID_PAYLOAD_BY_TYPE))(
    'accepts a valid %s payload',
    (reportType, payload) => {
      expect(() =>
        validateReportPayload({ reportType, payload, schemaVersion: 1 }),
      ).not.toThrow();
    },
  );

  it.each([
    ['written CODING_RESEARCH', 'CODING_RESEARCH', writtenResearch, 1],
    ['FEATURE_SYNC_DECISION V2', 'FEATURE_SYNC_DECISION', decisionV2, 2],
    ['PROJECT_REPORT', 'PROJECT_REPORT', projectReportPayload, 1],
  ])('accepts %s', (_name, reportType, payload, schemaVersion) => {
    expect(() =>
      validateReportPayload({ reportType, payload, schemaVersion }),
    ).not.toThrow();
  });

  // Inline visuals are never handed to a later phase, so they have no summary.
  it.each(
    Object.keys(VALID_PAYLOAD_BY_TYPE).filter(
      (type) => type !== 'INLINE_VISUAL',
    ),
  )('names the missing required field for %s', (reportType) => {
    const { summary: _summary, ...withoutSummary } = VALID_PAYLOAD_BY_TYPE[
      reportType as keyof typeof VALID_PAYLOAD_BY_TYPE
    ] as Record<string, unknown>;

    const failure = failureOf({
      reportType,
      payload: withoutSummary,
      schemaVersion: 1,
    });

    expect(failure.reportType).toBe(reportType);
    expect(failure.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/summary',
          keyword: 'required',
          missingProperty: 'summary',
        }),
      ]),
    );
  });

  it('reports nested field paths for malformed nested fields', () => {
    const failure = failureOf({
      reportType: 'FEATURE_SYNC',
      schemaVersion: 1,
      payload: {
        ...VALID_PAYLOAD_BY_TYPE.FEATURE_SYNC,
        reconciliationOptions: [{ description: 'Repair' }],
      },
    });

    expect(failure.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/reconciliationOptions/0/discrepancyIndices',
          missingProperty: 'discrepancyIndices',
        }),
      ]),
    );
  });

  it('rejects a payload whose discriminator differs from the envelope', () => {
    const failure = failureOf({
      reportType: 'SNAPSHOT',
      schemaVersion: 1,
      payload: VALID_PAYLOAD_BY_TYPE.COMMIT,
    });

    expect(failure.issues).toEqual([
      expect.objectContaining({
        path: '/reportType',
        keyword: 'reportTypeMismatch',
      }),
    ]);
  });

  it('selects the decision schema by version and rejects mismatches', () => {
    const v1 = VALID_PAYLOAD_BY_TYPE.FEATURE_SYNC_DECISION;

    expect(() =>
      validateReportPayload({
        reportType: 'FEATURE_SYNC_DECISION',
        payload: v1,
        schemaVersion: 1,
      }),
    ).not.toThrow();
    expect(
      failureOf({
        reportType: 'FEATURE_SYNC_DECISION',
        payload: v1,
        schemaVersion: 2,
      }).issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ missingProperty: 'decisionGroups' }),
      ]),
    );
    expect(
      failureOf({
        reportType: 'FEATURE_SYNC_DECISION',
        payload: decisionV2,
        schemaVersion: 1,
      }).issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ missingProperty: 'discrepancies' }),
      ]),
    );
  });

  it('rejects unsupported decision versions and lists the supported ones', () => {
    const failure = failureOf({
      reportType: 'FEATURE_SYNC_DECISION',
      payload: decisionV2,
      schemaVersion: 3,
    });

    expect(failure.schemaVersion).toBe(3);
    expect(failure.issues).toEqual([
      expect.objectContaining({
        path: '/schemaVersion',
        allowedValues: [1, 2],
      }),
    ]);
  });

  describe('CHANGE_WALKTHROUGH versions', () => {
    const excerpt = {
      serviceId: STUB_UUID,
      file: 'src/policy.ts',
      startLine: 1,
      endLine: 1,
      language: 'typescript',
      code: 'allow = false;',
      sourceVersion: { kind: 'WORKSPACE' },
      verification: {
        status: 'UNRESOLVED',
        reason: 'Service workspace unavailable',
      },
    };
    const flowV2 = {
      reportType: 'CHANGE_WALKTHROUGH',
      summary: 'Deny access by default.',
      targetRunId: STUB_UUID,
      steps: [
        {
          name: 'policy',
          role: 'Decides whether a request is allowed.',
          whatChanged: 'Requests are denied unless a rule allows them.',
          walkthrough: [{ excerpt, explanation: 'The new default' }],
          behavioralConsequence: 'Unmatched requests are refused.',
        },
        {
          name: 'consumer',
          role: 'Acts on checked requests.',
          bridgeBefore: 'The request is logged and queued as before.',
          diagramElementRefs: [{ diagramElementId: STUB_UUID }],
          whatChanged: 'It asks the policy first.',
          walkthrough: [{ excerpt, explanation: 'The check' }],
          behavioralConsequence: 'Refused requests never run.',
        },
      ],
      supportingChanges: [
        {
          kind: 'TESTS',
          title: 'Tests',
          changes: [{ title: 'Default denial', explanation: 'Guards it.' }],
        },
      ],
    };
    const legacyWithParts = {
      ...VALID_PAYLOAD_BY_TYPE.CHANGE_WALKTHROUGH,
      parts: [
        {
          name: 'policy',
          role: 'Decides access.',
          relations: 'Used by the consumer.',
        },
      ],
    };
    const validate = (payload: unknown, schemaVersion: number) => () =>
      validateReportPayload({
        reportType: 'CHANGE_WALKTHROUGH',
        payload,
        schemaVersion,
      });

    it('accepts saved V1 walkthroughs with or without parts, and V2 flow walkthroughs', () => {
      expect(
        validate(VALID_PAYLOAD_BY_TYPE.CHANGE_WALKTHROUGH, 1),
      ).not.toThrow();
      expect(validate(legacyWithParts, 1)).not.toThrow();
      expect(validate(flowV2, 2)).not.toThrow();
      expect(
        validate({ ...flowV2, steps: [], supportingChanges: undefined }, 2),
      ).not.toThrow();
    });

    it('rejects a payload whose shape belongs to the other version', () => {
      expect(
        failureOf({
          reportType: 'CHANGE_WALKTHROUGH',
          payload: flowV2,
          schemaVersion: 1,
        }).issues,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ missingProperty: 'groups' }),
        ]),
      );
      expect(
        failureOf({
          reportType: 'CHANGE_WALKTHROUGH',
          payload: legacyWithParts,
          schemaVersion: 2,
        }).issues,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ missingProperty: 'steps' }),
        ]),
      );
      expect(validate({ ...flowV2, groups: [] }, 2)).toThrow(
        ReportPayloadValidationException,
      );
      expect(validate({ ...flowV2, schemaVersion: 2 }, 2)).toThrow(
        ReportPayloadValidationException,
      );
    });

    it('names missing and empty fields inside a flow step', () => {
      const [first] = flowV2.steps;
      const { behavioralConsequence: _dropped, ...withoutConsequence } = first!;
      const failure = failureOf({
        reportType: 'CHANGE_WALKTHROUGH',
        schemaVersion: 2,
        payload: {
          ...flowV2,
          steps: [{ ...withoutConsequence, walkthrough: [] }],
        },
      });
      expect(failure.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: '/steps/0/behavioralConsequence',
            keyword: 'required',
          }),
          expect.objectContaining({
            path: '/steps/0/walkthrough',
            keyword: 'minItems',
          }),
        ]),
      );
    });

    it('rejects unsupported walkthrough versions and lists the supported ones', () => {
      expect(
        failureOf({
          reportType: 'CHANGE_WALKTHROUGH',
          payload: flowV2,
          schemaVersion: 3,
        }).issues,
      ).toEqual([
        expect.objectContaining({
          path: '/schemaVersion',
          allowedValues: [1, 2],
        }),
      ]);
    });
  });

  describe('REVIEW versions', () => {
    const issuesFor = (payload: unknown, schemaVersion = 2) =>
      failureOf({ reportType: 'REVIEW', payload, schemaVersion }).issues;
    const [finding] = REVIEW_REPORT_V2.findings;
    const withFinding = (changed: Record<string, unknown>) => ({
      ...REVIEW_REPORT_V2,
      findings: [{ ...finding, ...changed }],
    });
    const withTaskOutcome = (changed: Record<string, unknown>) => ({
      ...REVIEW_REPORT_V2,
      assessment: {
        ...REVIEW_REPORT_V2.assessment,
        taskOutcome: {
          ...REVIEW_REPORT_V2.assessment.taskOutcome,
          ...changed,
        },
      },
    });

    it('accepts a version 2 result, with or without findings and questions', () => {
      const clean = { ...REVIEW_REPORT_V2, findings: [], questions: [] };

      for (const payload of [REVIEW_REPORT_V2, clean]) {
        expect(() =>
          validateReportPayload({
            reportType: 'REVIEW',
            payload,
            schemaVersion: 2,
          }),
        ).not.toThrow();
      }
    });

    it.each([
      [
        'a criterion check without a result',
        withTaskOutcome({ result: undefined }),
        '/assessment/taskOutcome/result',
      ],
      [
        'a criterion check with blank evidence',
        withTaskOutcome({ evidence: '  ' }),
        '/assessment/taskOutcome/evidence',
      ],
      [
        'an unknown result',
        withTaskOutcome({ result: 'PARTLY' }),
        '/assessment/taskOutcome/result',
      ],
      [
        'an assessment without the task outcome',
        {
          ...REVIEW_REPORT_V2,
          assessment: { acceptanceCriteria: [] },
        },
        '/assessment/taskOutcome',
      ],
      [
        'a finding missing a rating',
        withFinding({ reachability: undefined }),
        '/findings/0/reachability',
      ],
      [
        'a rating without a reason',
        withFinding({ productImpact: { level: 'LOW' } }),
        '/findings/0/productImpact/reason',
      ],
      [
        'a rating with an empty reason',
        withFinding({ correctness: { level: 'HIGH', reason: '' } }),
        '/findings/0/correctness/reason',
      ],
      [
        'a finding with a combined severity',
        withFinding({ severity: 'HIGH' }),
        '/findings/0/severity',
      ],
    ])('names the field for %s', (_name, payload, path) => {
      expect(issuesFor(JSON.parse(JSON.stringify(payload)))).toEqual(
        expect.arrayContaining([expect.objectContaining({ path })]),
      );
    });

    it('keeps an overall verdict or severity out of version 2', () => {
      for (const extra of [{ disposition: 'CLEAN' }, { severity: 'HIGH' }]) {
        expect(issuesFor({ ...REVIEW_REPORT_V2, ...extra })).toEqual(
          expect.arrayContaining([expect.objectContaining({ keyword: 'not' })]),
        );
      }
    });

    it('never reads an incomplete version 2 result as a historical one', () => {
      expect(issuesFor(REVIEW_REPORT_V2, 1)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ missingProperty: 'disposition' }),
        ]),
      );
      expect(issuesFor(VALID_PAYLOAD_BY_TYPE.REVIEW)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ missingProperty: 'assessment' }),
        ]),
      );
    });

    it('rejects an unsupported version and a mismatched discriminator', () => {
      expect(issuesFor(REVIEW_REPORT_V2, 5)).toEqual([
        expect.objectContaining({
          path: '/schemaVersion',
          allowedValues: [1, 2, 3, 4],
        }),
      ]);
      expect(issuesFor({ ...REVIEW_REPORT_V2, reportType: 'COMMIT' })).toEqual([
        expect.objectContaining({ keyword: 'reportTypeMismatch' }),
      ]);
    });
  });

  describe('REVIEW version 3', () => {
    const issuesFor = (payload: unknown) =>
      failureOf({ reportType: 'REVIEW', payload, schemaVersion: 3 }).issues;
    const [finding] = REVIEW_REPORT_V3.findings;
    const withFinding = (changed: Record<string, unknown>) =>
      JSON.parse(
        JSON.stringify({
          ...REVIEW_REPORT_V3,
          findings: [{ ...finding, ...changed }],
        }),
      );

    it('accepts a result rated by behavior mismatch, frequency and product impact', () => {
      const clean = { ...REVIEW_REPORT_V3, findings: [], questions: [] };

      for (const payload of [REVIEW_REPORT_V3, clean]) {
        expect(() =>
          validateReportPayload({
            reportType: 'REVIEW',
            payload,
            schemaVersion: 3,
          }),
        ).not.toThrow();
      }
    });

    it.each([
      [
        'a finding missing a rating',
        { frequency: undefined },
        '/findings/0/frequency',
      ],
      [
        'a rating with a blank reason',
        { behaviorMismatch: { level: 'HIGH', reason: ' ' } },
        '/findings/0/behaviorMismatch/reason',
      ],
      [
        'a leftover correctness rating',
        { correctness: { level: 'HIGH', reason: 'Sure.' } },
        '/findings/0/correctness',
      ],
      [
        'a leftover reachability rating',
        { reachability: { level: 'LOW', reason: 'Rare.' } },
        '/findings/0/reachability',
      ],
    ])('names the field for %s', (_name, changed, path) => {
      expect(issuesFor(withFinding(changed))).toEqual(
        expect.arrayContaining([expect.objectContaining({ path })]),
      );
    });

    it('keeps the two rating meanings apart across versions', () => {
      expect(issuesFor(REVIEW_REPORT_V2)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: '/findings/0/correctness' }),
        ]),
      );
      expect(
        failureOf({
          reportType: 'REVIEW',
          payload: REVIEW_REPORT_V3,
          schemaVersion: 2,
        }).issues,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: '/findings/0/behaviorMismatch' }),
        ]),
      );
    });
  });

  describe('REVIEW version 4', () => {
    const issuesFor = (payload: unknown, schemaVersion = 4) =>
      failureOf({ reportType: 'REVIEW', payload, schemaVersion }).issues;
    const [row] = REVIEW_REPORT_V4.assessment.featureRequirements;
    const withRows = (featureRequirements: unknown[]) =>
      JSON.parse(
        JSON.stringify({
          ...REVIEW_REPORT_V4,
          assessment: { ...REVIEW_REPORT_V4.assessment, featureRequirements },
        }),
      );

    it('accepts requirement checks, including none', () => {
      for (const payload of [REVIEW_REPORT_V4, withRows([])]) {
        expect(() =>
          validateReportPayload({
            reportType: 'REVIEW',
            payload,
            schemaVersion: 4,
          }),
        ).not.toThrow();
      }
    });

    it.each([
      ['no result', { result: undefined }, 'result'],
      ['blank evidence', { evidence: ' ' }, 'evidence'],
      ['no Feature', { featureId: undefined }, 'featureId'],
      ['a blank statement', { requirement: '' }, 'requirement'],
    ])('names the field for a row with %s', (_name, changed, field) => {
      expect(issuesFor(withRows([{ ...row, ...changed }]))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: `/assessment/featureRequirements/0/${field}`,
          }),
        ]),
      );
    });

    it('requires the requirement checks that earlier versions do not allow', () => {
      expect(issuesFor(REVIEW_REPORT_V3)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: '/assessment/featureRequirements',
            keyword: 'required',
          }),
        ]),
      );
      expect(issuesFor(REVIEW_REPORT_V4, 3)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: '/assessment/featureRequirements',
            keyword: 'additionalProperties',
          }),
        ]),
      );
    });
  });

  it('keeps accepting any positive version for non-versioned report types', () => {
    expect(() =>
      validateReportPayload({
        reportType: 'SNAPSHOT',
        payload: VALID_PAYLOAD_BY_TYPE.SNAPSHOT,
        schemaVersion: 7,
      }),
    ).not.toThrow();
  });

  it('ignores internal envelope metadata but checks the payload itself', () => {
    expect(() =>
      validateReportPayload({
        reportType: 'SNAPSHOT',
        payload: {
          ...VALID_PAYLOAD_BY_TYPE.SNAPSHOT,
          __reportEnvelope: { agent: 'planner' },
        },
        schemaVersion: 1,
      }),
    ).not.toThrow();
  });

  it('rejects a report type with no registered schema', () => {
    expect(
      failureOf({ reportType: 'NOT_A_TYPE', payload: {}, schemaVersion: 1 })
        .issues[0],
    ).toMatchObject({ keyword: 'reportType' });
  });

  it('does not echo submitted values in the error message', () => {
    try {
      validateReportPayload({
        reportType: 'SNAPSHOT',
        payload: { reportType: 'SNAPSHOT', summary: 42, secret: 'hunter2' },
        schemaVersion: 1,
      });
    } catch (error) {
      expect(JSON.stringify((error as Error).message)).not.toContain('hunter2');
      return;
    }
    throw new Error('Expected the report to be rejected');
  });
});
