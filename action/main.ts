import { run } from '../src/cli.ts';

const input = (name: string): string => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim();
const root = input('root') || process.env.GITHUB_WORKSPACE || '.';

process.exitCode = run(['check', '--root', root], {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stdout.write(`${line}\n`),
  env: process.env,
});
