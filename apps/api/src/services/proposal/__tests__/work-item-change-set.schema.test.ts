import type { WorkItemChangeSetOperation } from '@hey-hey/contracts/api/models';
import {
  relationshipDecisionSchema,
  workItemChangeSetValidationRequestSchema,
} from '../work-item-change-set.schema';

const root = {
  refType: 'existing' as const,
  id: '10000000-0000-4000-8000-000000000001',
};
const temporaryWorkItem = {
  refType: 'temporary' as const,
  tempId: 'new-item',
};
const temporaryRelationship = {
  refType: 'temporary' as const,
  tempId: 'new-relationship',
};

const validOperations = [
  {
    op: 'designDoc.create',
    ref: { refType: 'temporary', tempId: 'design' },
    name: 'Plan design',
    markdown: '# Delivery design\n\nPreserve the supplied document.',
    parent: temporaryWorkItem,
  },
  {
    op: 'workItem.create',
    ref: temporaryWorkItem,
    name: 'New item',
  },
  { op: 'workItem.update', ref: root, name: 'Renamed item' },
  { op: 'workItem.delete', ref: root },
  {
    op: 'section.replace',
    ref: root,
    key: 'description',
    content: 'Updated description',
  },
  { op: 'section.clear', ref: root, key: 'description' },
  {
    op: 'relationship.create',
    ref: temporaryRelationship,
    source: root,
    target: temporaryWorkItem,
    edgeType: 'RELATED_TO',
    category: 'meta',
  },
  {
    op: 'relationship.update',
    ref: temporaryRelationship,
    reasoning: 'Updated reasoning',
  },
  { op: 'relationship.delete', ref: temporaryRelationship },
  {
    op: 'layout.replace',
    root,
    sectionKey: 'graphLayout',
    entries: [{ node: root, position: { x: 0, y: 0 } }],
  },
  { op: 'layout.clear', root, sectionKey: 'graphLayout' },
] satisfies WorkItemChangeSetOperation[];

describe('workItemChangeSetValidationRequestSchema', () => {
  it('requires a work-item parent for a document create', () => {
    const operation = {
      op: 'designDoc.create',
      ref: { refType: 'temporary', tempId: 'design' },
      name: 'Plan design',
      markdown: '# Delivery design',
    };

    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [operation],
      }).success,
    ).toBe(false);
    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [{ ...operation, parent: root }],
      }).success,
    ).toBe(true);
  });

  it('preserves Service ID arrays, including duplicates, through validation', () => {
    const serviceId = '10000000-0000-4000-8000-000000000002';
    const request = {
      root,
      operations: [
        {
          op: 'workItem.create',
          ref: temporaryWorkItem,
          name: 'New item',
          serviceIds: [serviceId, serviceId],
        },
        {
          op: 'workItem.update',
          ref: root,
          serviceIds: [serviceId, serviceId],
        },
      ],
    };
    expect(workItemChangeSetValidationRequestSchema.parse(request)).toEqual(
      request,
    );
  });

  it.each(validOperations.map((operation) => operation.op))(
    'accepts the OpenAPI shape for %s',
    (op) => {
      const operation = validOperations.find(
        (candidate) => candidate.op === op,
      );

      expect(
        workItemChangeSetValidationRequestSchema.safeParse({
          root,
          operations: [operation],
        }).success,
      ).toBe(true);
    },
  );

  it('rejects a CONDITIONAL relationship without its required predicate', () => {
    const result = workItemChangeSetValidationRequestSchema.safeParse({
      root,
      operations: [
        {
          op: 'relationship.create',
          ref: temporaryRelationship,
          source: root,
          target: temporaryWorkItem,
          edgeType: 'CONDITIONAL',
          category: 'flow',
          direction: 'forward',
        },
      ],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(JSON.stringify(result.error.issues)).toContain('predicate');
  });

  it('accepts a contract-valid CONDITIONAL relationship', () => {
    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'CONDITIONAL',
            category: 'flow',
            direction: 'forward',
            predicate: 'approved',
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('accepts a contract-valid STANDARD relationship', () => {
    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'STANDARD',
            category: 'flow',
            direction: 'forward',
          },
        ],
      }).success,
    ).toBe(true);
  });

  it.each(['STANDARD', 'CONDITIONAL'] as const)(
    'rejects a %s relationship without direction',
    (edgeType) => {
      const result = workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType,
            category: 'flow',
            ...(edgeType === 'CONDITIONAL' ? { predicate: 'approved' } : {}),
          },
        ],
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(JSON.stringify(result.error.issues)).toContain('direction');
    },
  );

  it('rejects a STANDARD relationship that declares a predicate', () => {
    const result = workItemChangeSetValidationRequestSchema.safeParse({
      root,
      operations: [
        {
          op: 'relationship.create',
          ref: temporaryRelationship,
          source: root,
          target: temporaryWorkItem,
          edgeType: 'STANDARD',
          category: 'flow',
          direction: 'forward',
          actionLabel: 'tap Continue',
          predicate: 'approved',
        },
      ],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(JSON.stringify(result.error.issues)).toContain('predicate');
  });

  it.each([undefined, 'retryCount < 3'])(
    'accepts a LOOP relationship with optional predicate %s',
    (predicate) => {
      expect(
        workItemChangeSetValidationRequestSchema.safeParse({
          root,
          operations: [
            {
              op: 'relationship.create',
              ref: temporaryRelationship,
              source: root,
              target: temporaryWorkItem,
              edgeType: 'LOOP',
              category: 'flow',
              ...(predicate === undefined ? {} : { predicate }),
            },
          ],
        }).success,
      ).toBe(true);
    },
  );

  describe('branch labels', () => {
    const otherWorkItem = { refType: 'existing', id: root.id };
    const existingRelationship = {
      refType: 'existing',
      id: '7a1f0c52-3c1e-4d8b-9a55-1d2f6f0b7c11',
    };
    const parseOnEveryPath = (predicate: string) => ({
      create: workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'CONDITIONAL',
            category: 'flow',
            direction: 'forward',
            predicate,
          },
        ],
      }),
      update: workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          { op: 'relationship.update', ref: existingRelationship, predicate },
        ],
      }),
      replace: relationshipDecisionSchema.safeParse({
        relationship: existingRelationship,
        decision: 'replace',
        replacement: {
          source: otherWorkItem,
          target: otherWorkItem,
          edgeType: 'CONDITIONAL',
          category: 'flow',
          direction: 'forward',
          predicate,
        },
      }),
    });

    it.each([
      'No script in either place, or regenerating',
      'Nothing is behind, or only the script is and the dialog was opened from Regenerate script',
      `Isn't "ready"? Größe – 50%; retry`,
    ])('accepts ordinary punctuation on every path: %s', (label) => {
      const { create, update, replace } = parseOnEveryPath(label);

      expect([create.success, update.success, replace.success]).toEqual([
        true,
        true,
        true,
      ]);
    });

    it.each([
      ['blank', '   '],
      ['multi-line', 'retry\nnow'],
      ['over 200 characters', 'a'.repeat(201)],
    ])('returns a %s label to the author on every path', (_case, label) => {
      for (const result of Object.values(parseOnEveryPath(label))) {
        expect(result.success).toBe(false);
        expect(JSON.stringify(result.error?.issues)).toContain('predicate');
      }
    });

    it('lets an update clear a label', () => {
      expect(
        workItemChangeSetValidationRequestSchema.safeParse({
          root,
          operations: [
            {
              op: 'relationship.update',
              ref: existingRelationship,
              predicate: null,
            },
          ],
        }).success,
      ).toBe(true);
    });
  });

  it('rejects a multi-line LOOP label', () => {
    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'LOOP',
            category: 'flow',
            predicate: 'retry\nnow',
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects a non-flow edge type declared in the flow category', () => {
    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'RELATED_TO',
            category: 'flow',
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('accepts nullable direction for meta relationships', () => {
    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'RELATED_TO',
            category: 'meta',
            direction: null,
          },
        ],
      }).success,
    ).toBe(true);
  });

  it.each(['STANDARD', 'CONDITIONAL', 'LOOP'] as const)(
    'accepts an optional action label on %s flow relationships',
    (edgeType) => {
      const result = workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType,
            category: 'flow',
            ...(edgeType === 'STANDARD' || edgeType === 'CONDITIONAL'
              ? { direction: 'forward' }
              : {}),
            ...(edgeType === 'CONDITIONAL' ? { predicate: 'approved' } : {}),
            actionLabel: 'tap Continue',
          },
        ],
      });

      expect(result.success).toBe(true);
    },
  );

  describe('transition role', () => {
    const create = (extra: Record<string, unknown>) => ({
      root,
      operations: [
        {
          op: 'relationship.create',
          ref: temporaryRelationship,
          source: root,
          target: temporaryWorkItem,
          ...extra,
        },
      ],
    });
    const standard = {
      edgeType: 'STANDARD',
      category: 'flow',
      direction: 'forward',
    };

    it.each(['PRIMARY_PROGRESSION', 'ERROR_PATH', 'RECOVERY', 'RETURN'])(
      'accepts %s on each flow variant and leaves it optional',
      (transitionRole) => {
        for (const variant of [
          standard,
          { ...standard, edgeType: 'CONDITIONAL', predicate: 'approved' },
          { edgeType: 'LOOP', category: 'flow' },
        ]) {
          expect(
            workItemChangeSetValidationRequestSchema.safeParse(
              create({ ...variant, transitionRole }),
            ).success,
          ).toBe(true);
          expect(
            workItemChangeSetValidationRequestSchema.safeParse(create(variant))
              .success,
          ).toBe(true);
        }
      },
    );

    it('rejects an unsupported role and a role on a non-flow relationship', () => {
      expect(
        workItemChangeSetValidationRequestSchema.safeParse(
          create({ ...standard, transitionRole: 'HAPPY_PATH' }),
        ).success,
      ).toBe(false);
      expect(
        workItemChangeSetValidationRequestSchema.safeParse(
          create({
            edgeType: 'RELATED_TO',
            category: 'meta',
            transitionRole: 'RECOVERY',
          }),
        ).success,
      ).toBe(false);
    });

    it('keeps the variant matrix when a role is present', () => {
      expect(
        workItemChangeSetValidationRequestSchema.safeParse(
          create({ ...standard, predicate: 'x', transitionRole: 'ERROR_PATH' }),
        ).success,
      ).toBe(false);
    });

    it('lets an update set, change or explicitly clear a role', () => {
      for (const transitionRole of ['ERROR_PATH', null]) {
        expect(
          workItemChangeSetValidationRequestSchema.safeParse({
            root,
            operations: [
              {
                op: 'relationship.update',
                ref: {
                  refType: 'existing',
                  id: '11111111-1111-4111-8111-111111111111',
                },
                transitionRole,
              },
            ],
          }).success,
        ).toBe(true);
      }
    });
  });

  it('rejects a whitespace-only flow action label', () => {
    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'STANDARD',
            category: 'flow',
            direction: 'forward',
            actionLabel: '  \t  ',
          },
        ],
      }).success,
    ).toBe(false);
  });

  it.each([null, 'forward'])(
    'rejects direction on LOOP relationships',
    (direction) => {
      const result = workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [
          {
            op: 'relationship.create',
            ref: temporaryRelationship,
            source: root,
            target: temporaryWorkItem,
            edgeType: 'LOOP',
            category: 'flow',
            direction,
          },
        ],
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(JSON.stringify(result.error.issues)).toContain('direction');
    },
  );

  it.each([
    ['workItem.create', 'name'],
    ['workItem.update', 'ref'],
    ['workItem.delete', 'ref'],
    ['section.replace', 'content'],
    ['section.clear', 'key'],
    ['relationship.create', 'target'],
    ['relationship.update', 'ref'],
    ['relationship.delete', 'ref'],
    ['layout.replace', 'entries'],
    ['layout.clear', 'sectionKey'],
  ])('rejects %s when required field %s is absent', (op, requiredField) => {
    const valid = validOperations.find((operation) => operation.op === op);
    const malformed = JSON.parse(JSON.stringify(valid)) as Record<
      string,
      unknown
    >;
    delete malformed[requiredField];

    expect(
      workItemChangeSetValidationRequestSchema.safeParse({
        root,
        operations: [malformed],
      }).success,
    ).toBe(false);
  });
  it('accepts a typed document relationship to a same-change-set document', () => {
    const document = { refType: 'temporary', tempId: 'plan-design' };
    const result = workItemChangeSetValidationRequestSchema.safeParse({
      root,
      operations: [
        {
          op: 'designDoc.create',
          ref: document,
          name: 'Plan design',
          markdown: '# Design\n\nThe reviewed design.',
          parent: root,
        },
        {
          op: 'relationship.create',
          ref: temporaryRelationship,
          source: root,
          sourceEntityType: 'TASK',
          target: document,
          targetEntityType: 'DESIGN_DOC',
          edgeType: 'RELATED_TO',
        },
      ],
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.operations[1]).toMatchObject({
        sourceEntityType: 'TASK',
        targetEntityType: 'DESIGN_DOC',
        target: document,
      });
    }
  });
});
