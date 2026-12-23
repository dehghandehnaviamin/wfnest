import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { run } from '../src/cli.ts';

// Checked on Linux, macOS and Windows, so this also proves that every OS writes the same bytes.
it('the committed example is up to date', () => {
  const root = fileURLToPath(new URL('../examples/monorepo', import.meta.url));
  const err: string[] = [];
  expect(run(['check', '--root', root], { out: () => {}, err: (l) => err.push(l), env: {} }), err.join('\n')).toBe(0);
});
