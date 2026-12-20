import { expect, it } from 'vitest';
import { diffLines } from '../../src-react/features/backup/diff-lines';

it.each([6, 7])('keeps three lines around changes separated by %i lines', count => {
  const rows = Array.from({ length: count }, (_, i) => String(i));
  const file = (value: string) => [value, ...rows, value].join('\n');
  const lines = diffLines(file('old'), file('new'));
  expect(lines.filter(line => typeof line === 'number')).toEqual(count === 6 ? [] : [1]);
  expect(lines.slice(0, 3)).toEqual(['- old', '+ new', '  0']);
  expect(lines.slice(-2)).toEqual(['- old', '+ new']);
});

it('anchors long insertions and deletions in large templates', () => {
  const head = Array.from({ length: 5000 }, (_, i) => 'head' + i);
  const tail = Array.from({ length: 5000 }, (_, i) => 'tail' + i);
  const extra = Array(64).fill('added');
  const original = [...head, ...tail].join('\n');
  const edited = [...head, ...extra, ...tail].join('\n');
  const added = diffLines(original, edited);
  expect(added).toEqual([4997, '  head4997', '  head4998', '  head4999', ...Array(64).fill('+ added'),
    '  tail0', '  tail1', '  tail2', 4997]);
  expect(diffLines(edited, original)).toEqual(added.map(line => line === '+ added' ? '- added' : line));
});

it('keeps entire new or deleted entries and handles redacted changes', () => {
  expect(diffLines(undefined, 'a\nb')).toEqual(['+ a', '+ b']);
  expect(diffLines('a\nb', undefined)).toEqual(['- a', '- b']);
  expect(diffLines('••••', '••••')).toEqual([]);
});
