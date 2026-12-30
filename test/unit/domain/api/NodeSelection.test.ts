import { describe, expect, it } from 'vitest';
import NodeSelection from '../../../../src/domain/api/NodeSelection.ts';
import NodeSelectionQuestion from '../../../../src/domain/api/NodeSelectionQuestion.ts';
import PageSize from '../../../../src/domain/api/PageSize.ts';
import EdgeSelection from '../../../../src/domain/api/EdgeSelection.ts';
import PresenceCriteria from '../../../../src/domain/api/PresenceCriteria.ts';
import OpticQuestionError from '../../../../src/domain/errors/OpticQuestionError.ts';

describe('NodeSelection (#816 S4)', () => {
  it('holds its keys sorted and once each, frozen', () => {
    const selection = NodeSelection.of({ properties: ['title', 'owner', 'title'] });
    expect(selection).toMatchObject({ properties: ['owner', 'title'], content: false });
    expect(Object.isFrozen(selection) && Object.isFrozen(selection.properties)).toBe(true);
    expect(NodeSelection.of({ content: true })).toMatchObject({ properties: [], content: true });
  });

  it('refuses no criterion, an empty key, a string for the keys, and content that is not a boolean', () => {
    expect(() => NodeSelection.of({})).toThrow(OpticQuestionError);
    expect(() => NodeSelection.of({ properties: [], content: false })).toThrow(OpticQuestionError);
    expect(() => NodeSelection.of({ properties: ['title', ''] })).toThrow(OpticQuestionError);
    // @ts-expect-error A list of keys, not one key
    expect(() => NodeSelection.of({ properties: 'title' })).toThrow(OpticQuestionError);
    const sparse = ['title'];
    sparse.length = 2;
    expect(() => NodeSelection.of({ properties: sparse })).toThrow(OpticQuestionError);
    // @ts-expect-error Keys are strings
    expect(() => NodeSelection.of({ properties: [1] })).toThrow(OpticQuestionError);
    // @ts-expect-error Content is a boolean
    expect(() => NodeSelection.of({ properties: ['title'], content: 'yes' })).toThrow(OpticQuestionError);
  });

  it('is the same as a selection that asks the same, in any key order', () => {
    const title = NodeSelection.of({ properties: ['title', 'owner'] });
    expect(PresenceCriteria.same(title, NodeSelection.of({ properties: ['owner', 'title'] }))).toBe(true);
    expect(PresenceCriteria.same(title, NodeSelection.of({ properties: ['owner', 'title'], content: true }))).toBe(false);
    expect(PresenceCriteria.same(title, NodeSelection.of({ properties: ['title'] }))).toBe(false);
    expect(PresenceCriteria.same(title, NodeSelection.of({ properties: ['owner', 'zone'] }))).toBe(false);
    expect(PresenceCriteria.same(title, EdgeSelection.of({ properties: ['owner', 'title'] }))).toBe(false);
    expect(PresenceCriteria.same(title, null)).toBe(false);
    expect(PresenceCriteria.same(null, title)).toBe(false);
    expect(PresenceCriteria.same(null, null)).toBe(true);
  });

  it('is asked by a paged question that keeps it when the page size changes', () => {
    const selection = NodeSelection.of({ content: true });
    const question = new NodeSelectionQuestion(selection);
    expect(question).toMatchObject({ name: 'node.selection/v1', selection, pageSize: PageSize.DEFAULT });
    expect(question.withPageSize(PageSize.of(3))).toMatchObject({ selection, pageSize: PageSize.of(3) });
    // @ts-expect-error The question takes a NodeSelection, not its criteria
    expect(() => new NodeSelectionQuestion({ content: true })).toThrow(OpticQuestionError);
  });
});
