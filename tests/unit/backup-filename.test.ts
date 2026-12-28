import { expect, it } from 'vitest';
import { backupModules } from '../../shared/backup';
import { backupFilename } from '../../src-react/features/backup/filename';

it('names every selection in module order using the local calendar', () => {
  const names = ['configs_', 'nodes_', 'configs-nodes_', 'templates_', 'configs-templates_', 'nodes-templates_', ''];
  names.forEach((scope, index) => {
    const selection = backupModules.filter((_, bit) => (index + 1) & (1 << bit)).reverse();
    expect(backupFilename(selection, new Date(2026, 11, 31, 23, 59, 59))).toBe('sing-sub_' + scope + '20261231_235959.json');
    expect(backupFilename(selection, new Date(2027, 0, 1, 0, 0, 1))).toBe('sing-sub_' + scope + '20270101_000001.json');
  });
});
