import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { DEFAULTS, isRecord } from './config.ts';
import { likelyServices, serviceDirs } from './discover.ts';

/** Workspace patterns from pnpm, npm, yarn or bun, or else the usual directories that exist. */
export function detectSources(root: string): string[] {
  const declared = [...workspaces(join(root, 'pnpm-workspace.yaml'), 'packages'), ...workspaces(join(root, 'package.json'), 'workspaces')]
    .map((p) => p.replace(/^(!?)\.\//, '$1').replace(/\/+$/, ''))
    .filter((p) => p && p !== '.' && !p.includes('..') && !/[{}()?[\]]/.test(p));
  // `packages/**` would also match folders inside a package, so list the parents of real packages instead.
  const expanded = declared.flatMap((p) => {
    if (p.startsWith('!') || !p.includes('**')) return [p];
    return likelyServices(root, [p]).map((dir) => (dir.includes('/') ? `${dir.slice(0, dir.lastIndexOf('/'))}/*` : dir));
  });
  const patterns = [...new Set([...expanded, ...DEFAULTS.sources, 'libs/*', 'crates/*'])];
  return patterns.filter((p) => (p.startsWith('!') ? declared.some((d) => !d.startsWith('!')) : serviceDirs(root, [p]).length > 0));
}

function workspaces(file: string, key: string): string[] {
  if (!existsSync(file)) return [];
  try {
    const data: unknown = parse(readFileSync(file, 'utf8'));
    let value = isRecord(data) ? data[key] : undefined;
    if (isRecord(value)) value = value.packages;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export const SCOPE_WARNING =
  'scopePaths skips a workflow when nothing in its directory changed. If one of its jobs is a required check, ' +
  'the skipped check stays "Pending" and blocks the merge. Remove those checks from your branch rules first, ' +
  'or give those workflows their own "paths".';

export function configText(sources: string[], scopePaths: boolean): string {
  const list = sources.length ? sources : DEFAULTS.sources;
  return `# https://github.com/dehghandehnaviamin/wfnest
# Directories that can have their own .github/workflows
sources:
${list.map((s) => `  - ${/^[!*]/.test(s) ? JSON.stringify(s) : s}`).join('\n')}

# Run a workflow only when its own directory changes.
# Careful: a required check that is skipped this way stays "Pending" and blocks the merge.
scopePaths: ${scopePaths}

# {dir} is api, {path} is apps/api, {name} is the workflow's own name, {file} is its file name
name: "{dir} / {name}"
`;
}
