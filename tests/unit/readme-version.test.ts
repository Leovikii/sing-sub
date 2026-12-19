import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { version } from '../../package.json';

it.each([['README.md', 'Version'], ['README_zh-CN.md', '版本']])('%s shows the package version', (file, label) => {
  const url = `https://img.shields.io/badge/version-${version.replaceAll('-', '--')}-blue`;
  expect(readFileSync(file, 'utf8')).toContain(`![${label}](${url})`);
});
