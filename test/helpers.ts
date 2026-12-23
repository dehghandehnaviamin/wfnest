import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '../src/cli.ts';

export type Files = Record<string, string>;

export function project(files: Files, { git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wfnest-'));
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) put(path, text);
  if (git) {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '-A'], { cwd: root });
  }
  return {
    root,
    put,
    read: (path: string): string => readFileSync(join(root, path), 'utf8'),
    has: (path: string): boolean => existsSync(join(root, path)),
    flat: (): string[] => (existsSync(join(root, '.github/workflows')) ? readdirSync(join(root, '.github/workflows')).sort() : []),
    run: (args: string, env: Record<string, string> = {}) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = run([...args.split(' '), '--root', root], { out: (l) => out.push(l), err: (l) => err.push(l), env });
      return { code, out: out.join('\n'), err: err.join('\n') };
    },
  };
}

export const JOBS = 'jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n';
