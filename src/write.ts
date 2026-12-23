import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Compiled } from './compile.ts';
import { type Repo, WORKFLOWS } from './types.ts';

export interface Change {
  kind: 'create' | 'update' | 'delete';
  file: string;
  source?: string;
}

export function diff(repo: Repo, { outputs, orphans }: Compiled): Change[] {
  const current = new Map(repo.flat.map((f) => [f.file, f.text]));
  const changes: Change[] = orphans.map((file) => ({ kind: 'delete', file }));
  for (const { file, text, source } of outputs) {
    if (current.get(file) !== text) {
      changes.push({ kind: current.has(file) ? 'update' : 'create', file, source: source.path });
    }
  }
  return changes;
}

export function write(root: string, { outputs }: Compiled, changes: Change[]): void {
  mkdirSync(join(root, WORKFLOWS), { recursive: true });
  // Deletes come first so that a change of letter case works on macOS and Windows.
  for (const { file } of changes.filter((c) => c.kind === 'delete')) rmSync(join(root, WORKFLOWS, file));
  for (const { file } of changes.filter((c) => c.kind !== 'delete')) {
    writeFileSync(join(root, WORKFLOWS, file), outputs.find((o) => o.file === file)!.text);
  }
}
