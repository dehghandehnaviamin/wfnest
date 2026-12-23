import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { type Files, JOBS, project } from './helpers.ts';

const W = '.github/workflows';
const forDir = (dir: string, extra = ''): string => `name: CI\non:\n  push:\n    paths:\n      - '${dir}/**'\n${extra}${JOBS}`;
const migrated = (files: Files, args = '--write') => {
  const p = project({ 'apps/api/x': '', 'apps/web/x': '', ...files }, { git: true });
  return { p, ...p.run(`migrate ${args}`) };
};

it('only previews by default', () => {
  const { p, out } = migrated({ [`${W}/test.yml`]: forDir('apps/api') }, '--keep-names');
  expect(out).toContain('1 workflow would move');
  expect(p.flat()).toEqual(['test.yml']);
  expect(p.has('wfnest.yml')).toBe(false);
});

it('moves the source unchanged, builds, and leaves shared workflows', () => {
  const text = forDir('apps/api', `      - .github/workflows/test.yml\n`);
  const shared = `name: Lint\non: push\n${JOBS}`;
  const { p, code } = migrated({ [`${W}/test.yml`]: text, [`${W}/lint.yml`]: shared });
  expect(code).toBe(0);
  expect(p.read(`apps/api/${W}/test.yml`)).toBe(text);
  expect(p.read(`${W}/lint.yml`)).toBe(shared);
  expect(p.flat()).toEqual(['api--test.yml', 'lint.yml']);
  expect(parse(p.read(`${W}/api--test.yml`)).on.push.paths).toEqual(['apps/api/**', `${W}/api--test.yml`]);
  expect(p.run('check').code).toBe(0);
});

it.each<[string, Files, string]>([
  ['an OIDC token', { [`${W}/test.yml`]: forDir('apps/api', 'permissions:\n  id-token: write\n') }, 'OIDC'],
  ['a reusable workflow', { [`${W}/test.yml`]: forDir('apps/api', '  workflow_call:\n') }, 'reusable'],
  ['a badge', { [`${W}/test.yml`]: forDir('apps/api'), 'README.md': `x/actions/${W.slice(8)}/test.yml/badge.svg` }, 'README.md'],
  ['a script in a workflow', { [`${W}/test.yml`]: forDir('apps/api'), [`${W}/run.yml`]: `on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: gh workflow run test.yml\n` }, 'run.yml'],
  ['a call from a shared workflow', { [`${W}/test.yml`]: forDir('apps/api'), [`${W}/all.yml`]: `on: push\njobs:\n  a:\n    uses: ./${W}/test.yml\n` }, 'all.yml'],
])('keeps the file name for %s', (_, files, reason) => {
  const { p, out } = migrated(files);
  expect(out).toContain('file name kept');
  expect(out).toContain(reason);
  expect(p.flat()).toContain('test.yml');
  expect(parse(p.read('wfnest.yml')).overrides[`apps/api/${W}/test.yml`]).toEqual({ file: 'test.yml' });
  expect(p.run('check').code).toBe(0);
});

it('ignores longer file names that only end the same way', () => {
  const { out } = migrated({ [`${W}/test.yml`]: forDir('apps/api'), 'README.md': 'my-test.yml config/test.yml test.yml.bak' });
  expect(out).not.toContain('kept');
});

it('keeps the display name when a shared workflow waits for it', () => {
  const { p } = migrated({ [`${W}/test.yml`]: forDir('apps/api'), [`${W}/after.yml`]: `on:\n  workflow_run:\n    workflows: [CI]\n${JOBS}` });
  expect(parse(p.read(`${W}/api--test.yml`)).name).toBe('CI');
});

it('keeps names that two services share when one of them waits', () => {
  const { p } = migrated({
    [`${W}/a.yml`]: forDir('apps/api'), [`${W}/b.yml`]: forDir('apps/web'),
    [`${W}/deploy.yml`]: `on:\n  push:\n    paths: ['apps/api/**']\n  workflow_run:\n    workflows: [CI]\n${JOBS}`,
  });
  expect(parse(p.read(`${W}/api--a.yml`)).name).toBe('CI');
  expect(parse(p.read(`${W}/web--b.yml`)).name).toBe('CI');
  expect(parse(p.read(`${W}/api--deploy.yml`)).on.workflow_run.workflows).toEqual(['CI']);
});

it('leaves a workflow whose shared action would be shadowed', () => {
  const { p, out } = migrated({
    [`${W}/test.yml`]: `on:\n  push:\n    paths: ['apps/api/**']\njobs:\n  a:\n    runs-on: x\n    steps:\n      - uses: ./.github/actions/s\n`,
    '.github/actions/s/action.yml': 'name: x\n', 'apps/api/.github/actions/s/action.yml': 'name: y\n',
  });
  expect(out).toContain('moving it would change what it does');
  expect(p.flat()).toEqual(['test.yml']);
});

it.each<[string, string, string | null]>([
  ['api-test.yml', `on: push\nenv:\n  DIR: apps/api\n${JOBS}`, 'file name and contents'],
  ['api-test.yml', `on: push\n${JOBS}`, null],
  ['x.yml', `on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: a\n        working-directory: apps/api\n      - run: b\n`, null],
  ['x.yml', `on:\n  push:\n    paths: ['apps/api/**', package.json, .github/x]\n${JOBS}`, 'path filter'],
  ['x.yml', `on:\n  push:\n    paths: ['apps/api/**', 'cli/**']\n${JOBS}`, null],
  ['x.yml', `on: push\ndefaults:\n  run:\n    working-directory: ./apps/api\n${JOBS}`, 'working directory'],
  ['x.yml', `on:\n  push:\n    paths: ['apps/**']\n${JOBS}`, null],
  ['x.yml', `on:\n  push:\n    paths: ['apps/api/**', 'apps/web/**']\n${JOBS}`, null],
  ['api.yml', `on:\n  push:\n    paths: ['apps/api/**', 'apps/web/**']\n${JOBS}`, 'path filter and file name'],
])('guesses the service of %s', (file, text, reason) => {
  const { out } = migrated({ [`${W}/${file}`]: text }, '--keep-names');
  expect(out).toContain(reason ? `apps/api/${W}/${file}  (${reason})` : 'Nothing to move');
});

it('suggests a service when only the file name matches', () => {
  expect(migrated({ [`${W}/api-test.yml`]: `on: push\n${JOBS}` }).out).toContain('--map api-test.yml=apps/api');
});

it('does not take folders inside a package for services', () => {
  const { p } = migrated({
    'wfnest.yml': 'sources: ["apps/**"]\n', 'apps/api/package.json': '{}', 'apps/api/src/x/a': '',
    [`${W}/test.yml`]: `on:\n  push:\n    paths: ['apps/api/src/x/**']\n${JOBS}`,
  });
  expect(p.has(`apps/api/${W}/test.yml`)).toBe(true);
});

it('names the file that blocks a migration', () => {
  const { err } = migrated({ [`apps/web/${W}/bad.yml`]: 'x: 1\n', [`${W}/test.yml`]: forDir('apps/api') });
  expect(err).toContain(`fix this first: apps/web/${W}/bad.yml`);
});

it('honors --map and --skip, and rejects bad ones', () => {
  const files = { [`${W}/x.yml`]: `on: push\n${JOBS}`, [`${W}/api.yml`]: `on: push\n${JOBS}` };
  const { p, out } = migrated(files, '--map x.yml=apps/web --skip api.yml --write');
  expect(out).toContain('skipped with --skip');
  expect(p.flat()).toEqual(['api.yml', 'web--x.yml']);
  expect(migrated(files, '--map x.yml=apps/nope').err).toContain('not one of the sources');
  expect(migrated(files, '--skip nope.yml').err).toContain('no hand-written workflow');
});

it('keeps comments in an existing config', () => {
  const { p } = migrated({ 'wfnest.yml': '# mine\nsources:\n  - apps/* # here\n', [`${W}/test.yml`]: forDir('apps/api', '  workflow_call:\n') });
  expect(p.read('wfnest.yml')).toContain('# mine\nsources:\n  - apps/* # here\n');
  expect(p.read('wfnest.yml')).toContain('file: test.yml');
});
