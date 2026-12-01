import {
  ProposalToolsProvider,
  CREATE_WORK_ITEM_TOOL_DESCRIPTION,
  EDIT_WORK_ITEM_TOOL_DESCRIPTION,
  createWorkItemParameters,
  editWorkItemParameters,
} from '../tools/proposal-tools.provider';
import { LIFECYCLE_AWARE_TASK_EDIT_SAFETY_SUMMARY } from '../tools/tool-guidance';

describe('generic task edit tool descriptions', () => {
  it('explains project-graph receipts before work-item creation', () => {
    expect(CREATE_WORK_ITEM_TOOL_DESCRIPTION).toContain(
      'same project and agent session',
    );
    expect(CREATE_WORK_ITEM_TOOL_DESCRIPTION).toContain(
      'reuse it for several related creations',
    );
    expect(CREATE_WORK_ITEM_TOOL_DESCRIPTION).toContain(
      'separate from guidanceToken',
    );
    expect(
      createWorkItemParameters.shape.searchReceiptId.description,
    ).toContain(
      'Optional in the input schema so omission gets an actionable error',
    );
  });

  it('exposes only the generic work-item edit tool', () => {
    const prototype = ProposalToolsProvider.prototype;
    const editTools = Object.getOwnPropertyNames(prototype).flatMap((key) => {
      const method = Object.getOwnPropertyDescriptor(prototype, key)?.value;
      if (typeof method !== 'function') {
        return [];
      }
      const metadata = Reflect.getMetadata('mcp:tool', method);
      return metadata?.name.startsWith('edit_') ? [metadata.name] : [];
    });
    expect(editTools.sort()).toEqual(['edit_design_doc', 'edit_work_item']);
  });

  it('advertises canonical Diagram authoring vocabulary on create_work_item', () => {
    expect(CREATE_WORK_ITEM_TOOL_DESCRIPTION).toContain('DIAGRAM');
    expect(CREATE_WORK_ITEM_TOOL_DESCRIPTION).toContain('DIAGRAM_ELEMENT');
    expect(CREATE_WORK_ITEM_TOOL_DESCRIPTION).not.toContain('workflow');
    expect(CREATE_WORK_ITEM_TOOL_DESCRIPTION).not.toContain('workflow_step');
  });

  it.each([['edit_work_item', EDIT_WORK_ITEM_TOOL_DESCRIPTION]])(
    'directs %s to the canonical lifecycle policy',
    (_name, description) => {
      expect(description).toContain(LIFECYCLE_AWARE_TASK_EDIT_SAFETY_SUMMARY);
      expect(description).toContain(
        'section content that records what the work does or did',
      );
      expect(description).toContain('check status before editing sections');
      expect(description).not.toMatch(
        /edit (?:the task|whenever|immediately)/i,
      );
    },
  );

  it.each([
    ['create_work_item', createWorkItemParameters],
    ['edit_work_item', editWorkItemParameters],
  ])(
    'tells %s that typed cross-entity relationships belong in edges',
    (_name, parameters) => {
      // Link-only edits need no guidance read, so the field itself says so.
      expect(parameters.shape.edges.description).toMatch(
        /typed cross-entity relationships .* belong here/i,
      );
    },
  );

  it('keeps parameter-facing guidance aligned with the same policy', () => {
    expect(editWorkItemParameters.shape.reason.description).toBe(
      'Why this change is being proposed',
    );
    expect(editWorkItemParameters.shape.sections.description).toContain(
      LIFECYCLE_AWARE_TASK_EDIT_SAFETY_SUMMARY,
    );
  });
});
