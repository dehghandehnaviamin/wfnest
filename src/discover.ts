import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { type Config, DEFAULTS, parseConfig } from './config.ts';
import { byText, CONFIG_FILE, type Flat, type Repo, type Source, toLf, WORKFLOWS } from './types.ts';

export const isWorkflowFile = (name: string): boolean => /\.ya?ml$/.test(name);

export function findRoot(from: string): string {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git')) || existsSync(join(dir, CONFIG_FILE))) return dir;
    if (dirname(dir) === dir) return resolve(from);
  }
}

export function loadConfig(root: string): Config {
  const file = join(root, CONFIG_FILE);
  return existsSync(file) ? parseConfig(readFileSync(file, 'utf8')) : DEFAULTS;
}

/** Directories matching the `sources` patterns. Supports `*`, `**` and a leading `!`. Never follows symlinks. */
export function serviceDirs(root: string, patterns: string[]): string[] {
  const found = new Set<string>();
  for (const pattern of patterns.filter((p) => !p.startsWith('!'))) {
    walk('', pattern.split('/'));
  }
  const excluded = patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1).split('/'));
  return [...found].filter((dir) => dir && !excluded.some((p) => pathMatches(p, dir.split('/')))).sort(byText);

  function walk(dir: string, segments: string[]): void {
    const [head, ...rest] = segments;
    if (head === undefined) {
      found.add(dir);
      return;
    }
    if (head === '**') walk(dir, rest);
    for (const child of childDirs(join(root, dir))) {
      const path = dir ? `${dir}/${child}` : child;
      if (head === '**') {
        if (!child.startsWith('.')) walk(path, segments);
      } else if (segmentMatches(head, child)) {
        walk(path, rest);
      }
    }
  }
}

const MANIFESTS = [
  'package.json', 'pyproject.toml', 'setup.py', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle',
  'build.gradle.kts', 'composer.json', 'Gemfile', 'mix.exs', 'Chart.yaml', 'Dockerfile',
];
const NOT_SERVICES = /(^|\/)(_*fixtures?_*|_*tests?_*|testdata|templates?|dist|build|vendor)(\/|$)/;

/** `**` also matches the folders inside a service, so keep only the ones that look like a service of their own. */
export function likelyServices(root: string, patterns: string[]): string[] {
  const exact = new Set(serviceDirs(root, patterns.filter((p) => p.startsWith('!') || !p.includes('**'))));
  return serviceDirs(root, patterns).filter(
    (dir) =>
      exact.has(dir) ||
      (!NOT_SERVICES.test(dir) && [...MANIFESTS, WORKFLOWS].some((name) => existsSync(join(root, dir, name)))),
  );
}

function childDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git')
      .map((e) => e.name);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
    throw error;
  }
}

const escapeRe = (s: string): string => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

function segmentMatches(pattern: string, name: string): boolean {
  if (name.startsWith('.') && !pattern.startsWith('.')) return false;
  return new RegExp(`^${escapeRe(pattern).replace(/\*/g, '.*')}$`).test(name);
}

function pathMatches(pattern: string[], path: string[]): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return path.length === 0;
  if (head === '**') return pathMatches(rest, path) || (path.length > 0 && pathMatches(pattern, path.slice(1)));
  return path[0] !== undefined && segmentMatches(head, path[0]) && pathMatches(rest, path.slice(1));
}

function workflowFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && isWorkflowFile(e.name))
      .map((e) => e.name)
      .sort(byText);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
    throw error;
  }
}

export function readRepo(root: string, config: Config): Repo {
  const sources: Source[] = serviceDirs(root, config.sources).flatMap((dir) =>
    workflowFiles(join(root, dir, WORKFLOWS)).map((file) => {
      const path = `${dir}/${WORKFLOWS}/${file}`;
      return { path, dir, file, text: toLf(readFileSync(join(root, path), 'utf8')) };
    }),
  );
  const flat: Flat[] = workflowFiles(join(root, WORKFLOWS)).map((file) => ({
    file,
    text: toLf(readFileSync(join(root, WORKFLOWS, file), 'utf8')),
  }));
  const lockFile = join(root, WORKFLOWS, 'actions.lock');
  return {
    sources,
    flat,
    ...(existsSync(lockFile) ? { lock: readFileSync(lockFile, 'utf8') } : {}),
    exists: (path) => existsSync(join(root, path)),
  };
}
