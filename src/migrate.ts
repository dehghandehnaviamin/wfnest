import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { type Compiled, compile, generatedFrom, nameOf, outputFile } from './compile.ts';
import { type Config, isRecord, type Override } from './config.ts';
import { findReferences, LOCAL } from './references.ts';
import { parseWorkflow, PATH_EVENTS, type Workflow } from './transform.ts';
import { CONFIG_FILE, type Flat, type Repo, type Source, UserError, WORKFLOWS } from './types.ts';

export interface Move {
  file: string;
  dir: string;
  to: string;
  output: string;
  reason: string;
  /** Why the file name or the display name is kept. */
  kept: string[];
  override: Override;
}

export interface Migration {
  moves: Move[];
  stays: { file: string; reason: string }[];
  repo: Repo;
  config: Config;
  compiled: Compiled;
}

export interface MigrateOptions {
  services: string[];
  map: Record<string, string>;
  skip: string[];
  keepNames: boolean;
  /** Text files that may mention a workflow by file name, apart from the workflows themselves. */
  mentions: Flat[];
}

export function planMigration(repo: Repo, config: Config, options: MigrateOptions): Migration {
  const stays: Migration['stays'] = [];
  const candidates: { file: string; text: string; workflow: Workflow; dir: string; reason: string }[] = [];
  const manual = repo.flat.filter((f) => generatedFrom(f.text) === undefined);
  const all = new Map<string, Workflow>();

  for (const file of [...Object.keys(options.map), ...options.skip]) {
    if (!manual.some((f) => f.file === file)) throw new UserError(`no hand-written workflow named ${file} in ${WORKFLOWS}`);
  }
  for (const { file, text } of manual) {
    try {
      const workflow = parseWorkflow(text);
      all.set(file, workflow);
      if (options.skip.includes(file)) {
        stays.push({ file, reason: 'skipped with --skip' });
        continue;
      }
      const guess = options.map[file] ? { dir: options.map[file], reason: 'set with --map' } : guessService(file, workflow, options.services);
      if (!guess.dir) stays.push({ file, reason: guess.reason });
      else if (repo.exists(`${guess.dir}/${WORKFLOWS}/${file}`)) stays.push({ file, reason: `${guess.dir}/${WORKFLOWS}/${file} already exists` });
      else candidates.push({ file, text, workflow, dir: guess.dir, reason: guess.reason });
    } catch (error) {
      stays.push({ file, reason: (error as Error).message });
    }
  }

  // Drop any workflow that cannot be moved without a change in behavior, then check the rest again.
  for (;;) {
    const result = attempt();
    if ('migration' in result) return result.migration;
    const index = candidates.findIndex((c) => c.file === result.file);
    if (index < 0) throw new UserError(`fix this first: ${result.file}: ${result.reason}`);
    candidates.splice(index, 1);
    stays.push({ file: result.file, reason: result.reason });
  }

  function attempt(): { migration: Migration } | { file: string; reason: string } {
    const dirOf = new Map(candidates.map((c) => [c.file, c.dir]));
    const moves = candidates.map(({ file, dir, reason, workflow }): Move => {
      const kept: string[] = [];
      const override: Override = {};
      const planned = outputFile(dir, file);
      const fileReason = planned === file ? undefined : whyKeepFile(file, workflow, dirOf);
      if (fileReason) {
        override.file = file;
        kept.push(`file name kept: ${fileReason}`);
      }
      const nameReason = whyKeepName(file, workflow, dirOf);
      if (nameReason) {
        override.name = nameOf(workflow) ?? `${WORKFLOWS}/${file}`;
        kept.push(`name kept: ${nameReason}`);
      }
      return { file, dir, to: `${dir}/${WORKFLOWS}/${file}`, output: override.file ?? planned, reason, kept, override };
    });

    const moved: Source[] = candidates.map(({ file, dir, text }) => ({ path: `${dir}/${WORKFLOWS}/${file}`, dir, file, text }));
    const next: Repo = { ...repo, sources: [...repo.sources, ...moved], flat: repo.flat.filter((f) => !dirOf.has(f.file)) };
    const nextConfig: Config = { ...config, overrides: { ...config.overrides } };
    for (const move of moves) {
      if (Object.keys(move.override).length) nextConfig.overrides[move.to] = move.override;
    }

    // Compare without scopePaths, which changes triggers on purpose.
    const plain = compile(next, { ...nextConfig, scopePaths: false });
    const compiled = compile(next, nextConfig);
    for (const result of [plain, compiled]) {
      const error = result.diagnostics.find((d) => d.level === 'error');
      if (error) return { file: moves.find((m) => m.to === error.file)?.file ?? error.file, reason: error.message };
    }
    const files = new Map(moves.map((m) => [m.file, m.output]));
    for (const move of moves) {
      const output = plain.outputs.find((o) => o.source.path === move.to)!;
      if (!sameBehavior(all.get(move.file)!, parseWorkflow(output.text), files, plain, move.dir)) {
        return { file: move.file, reason: 'moving it would change what it does' };
      }
    }
    return { migration: { moves, stays: stays.sort((a, b) => (a.file < b.file ? -1 : 1)), repo: next, config: nextConfig, compiled } };
  }

  function whyKeepFile(file: string, workflow: Workflow, dirOf: Map<string, string>): string | undefined {
    if (options.keepNames) return '--keep-names';
    if (usesOidc(workflow.data)) return 'it requests an OIDC token, and npm or cloud trust rules can depend on the file name';
    const on = workflow.data.on;
    if (on === 'workflow_call' || (Array.isArray(on) ? on.includes('workflow_call') : isRecord(on) && 'workflow_call' in on)) {
      return 'it is reusable, so other repositories may call it';
    }
    const handled = new RegExp(`^\\s*(?:-\\s+)?(?:uses:\\s*)?['"]?!?(?:\\./|\\$/)?\\.github/workflows/${escapeRe(file)}['"]?\\s*(?:#.*)?$`);
    const mention = mentionOf(file);
    for (const [other, { text }] of all) {
      const same = dirOf.get(other) === dirOf.get(file);
      if (text.split('\n').some((line) => mention.test(line) && !(same && handled.test(line)))) return `${WORKFLOWS}/${other} refers to it`;
    }
    const source = repo.sources.find((s) => mention.test(s.text));
    if (source) return `${source.path} refers to it`;
    const lock = repo.lock && mention.test(repo.lock) ? `${WORKFLOWS}/actions.lock` : undefined;
    const outside = lock ?? options.mentions.find((m) => mention.test(m.text))?.file;
    return outside && `${outside} refers to it`;
  }

  function whyKeepName(file: string, workflow: Workflow, dirOf: Map<string, string>): string | undefined {
    const ref = nameOf(workflow) ?? `${WORKFLOWS}/${file}`;
    const twins = [...all].filter(([other, w]) => (nameOf(w) ?? `${WORKFLOWS}/${other}`) === ref).length > 1;
    for (const [other, w] of all) {
      const same = dirOf.get(other) === dirOf.get(file);
      if ((!same || twins) && findReferences(w).some((r) => r.kind === 'workflow-name' && r.value === ref)) {
        return `${WORKFLOWS}/${other} waits for it`;
      }
      const compares = w.text.split('\n').some((l) => /github\.workflow\b(?!_)|workflow_run\.name/.test(l) && l.includes(ref));
      if (compares) return `${WORKFLOWS}/${other} compares it`;
    }
    return undefined;
  }
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const mentionOf = (file: string): RegExp =>
  new RegExp(`(?:workflows/|(?<![\\w./-]))${escapeRe(file)}(?![\\w-]|\\.\\w)`);

function usesOidc(data: Record<string, unknown>): boolean {
  const grants = (p: unknown): boolean => p === 'write-all' || (isRecord(p) && p['id-token'] === 'write');
  return grants(data.permissions) || (isRecord(data.jobs) && Object.values(data.jobs).some((j) => isRecord(j) && grants(j.permissions)));
}

/** True when the only differences are the name and references that follow a moved file. */
function sameBehavior(before: Workflow, after: Workflow, files: Map<string, string>, compiled: Compiled, dir: string): boolean {
  const expected = structuredClone(before.data);
  const set = (path: (string | number)[], value: string): void => {
    let node = expected as Record<string | number, unknown>;
    for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
    node[path.at(-1)!] = value;
  };
  for (const { kind, value, path } of findReferences(before)) {
    if (kind === 'job') {
      const [, prefix, rest] = LOCAL.exec(value)!;
      const target = files.get(rest!.slice(WORKFLOWS.length + 1));
      if (rest!.startsWith(`${WORKFLOWS}/`) && target) set(path, `${prefix}${WORKFLOWS}/${target}`);
    } else if (kind === 'path') {
      const file = value.split('/').at(-1)!;
      const target = files.get(file);
      if (target) set(path, value.slice(0, -file.length) + target);
    } else if (kind === 'workflow-name') {
      const own = compiled.outputs.find((o) => o.source.dir === dir && (o.originalName ?? `${WORKFLOWS}/${o.source.file}`) === value);
      if (own) set(path, own.name);
    }
  }
  expected.name = after.data.name;
  return isDeepStrictEqual(after.data, expected);
}

/**
 * Finds the one service a workflow is about, from its path filters, then its working directories,
 * then its file name. When the evidence is thin it only suggests one, in the reason.
 */
export function guessService(file: string, { data, text }: Workflow, services: string[]): { dir?: string; reason: string } {
  const owner = (path: string): string | undefined => {
    const clean = path.replace(/^\.\//, '').replace(/\/+$/, '');
    return services.filter((s) => clean === s || clean.startsWith(`${s}/`)).sort((a, b) => b.length - a.length)[0];
  };
  const named = byName(file, services);
  const suggest = (reason: string): { reason: string } => ({
    reason: named ? `${reason}. Maybe ${named}: --map ${file}=${named}` : reason,
  });

  const inPaths = new Set<string>();
  let others: string | undefined;
  for (const event of PATH_EVENTS) {
    const filters = isRecord(data.on) ? data.on[event] : undefined;
    for (const entry of isRecord(filters) ? [filters.paths ?? []].flat() : []) {
      if (typeof entry !== 'string' || entry.startsWith('!') || entry.startsWith('.')) continue;
      const dir = owner(entry);
      if (dir) inPaths.add(dir);
      // Files at the repo root, such as package.json, say nothing about the service.
      else if (/[/*]/.test(entry)) others ??= entry;
    }
  }
  const { dirs: inDirs, elsewhere } = workingDirs(data, owner);

  if (inPaths.size) {
    const [only] = inPaths;
    if (inPaths.size === 1 && !others) {
      return [...inDirs].some((d) => d !== only)
        ? suggest('its path filter and its working directories disagree')
        : { dir: only!, reason: 'path filter' };
    }
    if (named && inPaths.has(named)) return { dir: named, reason: 'path filter and file name' };
    return suggest(others ? `its path filter also covers ${others}` : 'its path filter covers several services');
  }
  if (others) return suggest(`its path filter covers ${others}`);
  if (inDirs.size > 1) return suggest('it works in several services');
  if (inDirs.size === 1 && !elsewhere) return { dir: [...inDirs][0]!, reason: 'working directory' };
  if (named && new RegExp(`(?<![\\w./-])(?:\\./)?${escapeRe(named)}(?![\\w-])`).test(text)) return { dir: named, reason: 'file name and contents' };
  return suggest('no single service found');
}

function byName(file: string, services: string[]): string | undefined {
  const words = (s: string): string => `-${s.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-`;
  const base = (dir: string): string => dir.split('/').at(-1)!;
  const name = words(file.replace(/\.ya?ml$/, ''));
  const hits = services.filter((s) => name.startsWith(words(base(s))) || name.endsWith(words(base(s))));
  const longest = Math.max(...hits.map((s) => base(s).length));
  const best = hits.filter((s) => base(s).length === longest);
  return best.length === 1 ? best[0] : undefined;
}

/** The services that `run` steps work in, and whether any step runs outside them. */
function workingDirs(data: Record<string, unknown>, owner: (path: string) => string | undefined): { dirs: Set<string>; elsewhere: boolean } {
  const dirs = new Set<string>();
  let elsewhere = false;
  const fallback = (scope: unknown): unknown => {
    const run = isRecord(scope) && isRecord(scope.defaults) ? scope.defaults.run : undefined;
    return isRecord(run) ? run['working-directory'] : undefined;
  };
  for (const job of isRecord(data.jobs) ? Object.values(data.jobs) : []) {
    if (!isRecord(job)) continue;
    if (typeof job.uses === 'string') elsewhere = true;
    for (const step of Array.isArray(job.steps) ? job.steps : []) {
      if (!isRecord(step) || step.run === undefined) continue;
      const at = step['working-directory'] ?? fallback(job) ?? fallback(data);
      const dir = typeof at === 'string' ? owner(at) : undefined;
      if (dir) dirs.add(dir);
      else elsewhere = true;
    }
  }
  return { dirs, elsewhere };
}

/** Tracked text files outside `.github/workflows` that contain one of the names. */
export function readMentions(root: string, files: string[]): Flat[] {
  if (!files.length) return [];
  let listed: string;
  try {
    listed = execFileSync('git', ['grep', '-l', '-z', '-I', '-F', ...files.flatMap((f) => ['-e', f]), '--', '.', `:(exclude)${WORKFLOWS}`], {
      cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw new UserError('migrate needs a git repository, to find places that mention a workflow by file name');
  }
  return listed.split('\0').filter((f) => f && existsSync(join(root, f))).map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));
}

export function applyMigration(root: string, { moves }: Migration, newConfig: string): void {
  const overrides = moves.filter((m) => Object.keys(m.override).length);
  const configPath = join(root, CONFIG_FILE);
  if (overrides.length || !existsSync(configPath)) {
    const doc = parseDocument(existsSync(configPath) ? readFileSync(configPath, 'utf8') : newConfig);
    for (const { to, override } of overrides) doc.setIn(['overrides', to], doc.createNode(override));
    writeFileSync(configPath, doc.toString({ lineWidth: 0 }));
  }
  for (const { file, to } of moves) {
    mkdirSync(dirname(join(root, to)), { recursive: true });
    renameSync(join(root, WORKFLOWS, file), join(root, to));
  }
}
