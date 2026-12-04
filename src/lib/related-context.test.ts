import { expect, it, vi } from 'vitest';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
// Group bounds without loading the browser renderer in Node.
vi.mock('@excalidraw/excalidraw', () => ({
  getCommonBounds: (elements: any[]) => [Math.min(...elements.map(e => e.x)), Math.min(...elements.map(e => e.y)), Math.max(...elements.map(e => e.x + e.width)), Math.max(...elements.map(e => e.y + e.height))],
}));
import { RELATED, relatedContext } from './related-context';

const el = (patch: object) => ({ isDeleted: false, x: 0, y: 0, width: 10, height: 10, customData: {}, ...patch }) as unknown as ExcalidrawElement;

const text = (id: string, words: string, patch: object = {}) => el({ id, type: 'text', text: words, originalText: words, width: 100, height: 40, ...patch });
const line = (id: string, from: number[], to: number[], patch: object = {}) =>
  el({ id, type: 'line', x: from[0], y: from[1], points: [[0, 0], [to[0] - from[0], to[1] - from[1]]], startBinding: null, endBinding: null, ...patch });
const edgeData = (fromId: string, toId: string, extra: object = {}) =>
  ({ noteDiagram: { kind: 'edge', diagramId: 'd', system: 'org', fromId, toId, fromSide: 'right', toSide: 'left', universal: true, ...extra } });

it('takes in notes tied by any connector: app connectors, bound arrows, and plain lines that just end on the note', () => {
  const elements = [
    text('src', 'Black-box testing checks outputs', { x: 0, y: 0 }),
    text('app', 'Mutation testing', { x: 300, y: 0 }),
    el({ id: 'c1', type: 'arrow', x: 100, y: 20, points: [[0, 0], [200, 0]], customData: edgeData('src', 'app') }),
    text('bound', 'SWDI Web app', { x: 300, y: 200 }),
    el({ id: 'a1', type: 'arrow', x: 300, y: 220, points: [[0, 0], [-200, -200]], startBinding: { elementId: 'bound' }, endBinding: { elementId: 'src' } }),
    text('loose', 'AI tester', { x: -300, y: 0 }),
    line('l1', [-195, 20], [-5, 20]),
    text('l1-label', 'checks', { containerId: 'l1', x: -100, y: 10 }),
    text('far', 'Airplane flight recorder', { x: 2000, y: 2000 }),
    line('l2', [1000, 1000], [2005, 2005]),
  ];
  const context = relatedContext(elements, 'src');
  expect(context).toEqual([
    'A note connected to it by a line:\nMutation testing',
    'A note connected to it by a line:\nSWDI Web app',
    'A note connected to it by a line labelled “checks”:\nAI tester',
  ]);
});

it('reaches the whole group at the other end, and the note asked about when it is in a group', () => {
  const elements = [
    text('src', 'Source', { groupIds: ['g0'] }), text('src2', 'Source part two', { y: 50, groupIds: ['g0'] }),
    text('m1', 'First half', { x: 300, groupIds: ['g1'] }), text('m2', 'Second half', { x: 300, y: 50, groupIds: ['g1'] }),
    el({ id: 'c', type: 'arrow', x: 100, y: 20, points: [[0, 0], [200, 0]], customData: edgeData('src2', 'm1', { fromGroup: 'g0', toGroup: 'g1' }) }),
  ];
  expect(relatedContext(elements, 'src')).toEqual(['A note connected to it by a line:\nFirst half\n\nSecond half']);
});

it('adds notes in the same frame, nearest first, and the notes inside a frame asked about', () => {
  const elements = [
    el({ id: 'f', type: 'frame', name: 'Testing', x: -10, y: -10, width: 1000, height: 1000 }),
    text('src', 'Black-box', { frameId: 'f' }),
    text('far', 'Far note', { x: 800, y: 800, frameId: 'f' }),
    text('near', 'Near note', { x: 120, frameId: 'f' }),
    el({ id: 'box', type: 'rectangle', x: 0, y: 300, width: 100, height: 40, frameId: 'f' }),
    text('box-label', 'Shape words', { containerId: 'box', frameId: 'f' }),
    text('outside', 'Not in the frame', { x: 2000 }),
  ];
  expect(relatedContext(elements, 'src')).toEqual([
    'A note in the same frame “Testing”:\nNear note',
    'A note in the same frame “Testing”:\nShape words',
    'A note in the same frame “Testing”:\nFar note',
  ]);
  expect(relatedContext(elements, 'f')[0]).toBe('A note inside the frame “Testing”:\nBlack-box');
});

it('leaves out Explain/Ask notes, repeats, deleted notes, and keeps within the limits', () => {
  const chip = el({ id: 'chip', type: 'rectangle', x: 300, customData: { noteAi: { question: 'q', parentId: 'src', role: 'selection' } } });
  const many = Array.from({ length: 12 }, (_, index) => text(`n${index}`, `${index} ${'w'.repeat(2000)}`, { x: 300, y: 100 + index * 60 }));
  const elements = [
    text('src', 'Source'), chip, text('chip-label', '"Source"', { containerId: 'chip' }),
    el({ id: 'lc', type: 'arrow', x: 100, y: 20, points: [[0, 0], [200, 0]], customData: edgeData('src', 'chip') }),
    text('dup', 'Already in the thread', { x: -300 }), line('ld', [-195, 20], [-5, 20]),
    text('gone', 'Deleted', { x: 0, y: 300, isDeleted: true }), line('lg', [50, 45], [50, 300]),
    ...many, ...many.map((note, index) => el({ id: `e${index}`, type: 'arrow', x: 100, y: 20, points: [[0, 0], [200, note.y]], customData: edgeData('src', note.id) })),
  ];
  const context = relatedContext(elements, 'src', ['Already in the thread']);
  expect(context.some(item => /Source|Deleted|Already/.test(item))).toBe(false);
  expect(context.length).toBeLessThanOrEqual(RELATED.notes);
  expect(context.every(item => item.split('\n').slice(1).join('\n').length <= RELATED.perNote)).toBe(true);
  expect(context.reduce((sum, item) => sum + item.split('\n').slice(1).join('\n').length, 0)).toBeLessThanOrEqual(RELATED.total);
});

it('follows a thread back to its note, so follow-up questions keep the note\'s neighbours', () => {
  const elements = [
    text('src', 'Black-box'), text('peer', 'Software testing', { x: -300 }), line('l', [-195, 20], [-5, 20]),
    text('answer', 'An answer', { x: 600, customData: { noteAi: { question: 'q', parentId: 'src', role: 'answer' } } }),
  ];
  expect(relatedContext(elements, 'answer')).toEqual(['A note connected to it by a line:\nSoftware testing']);
});
