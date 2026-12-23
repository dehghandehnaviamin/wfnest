import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type Compiled, compile } from './compile.ts';
import { type Config, DEFAULTS } from './config.ts';
import { findRoot, likelyServices, loadConfig, readRepo, serviceDirs } from './discover.ts';
import { configText, detectSources, SCOPE_WARNING } from './init.ts';
import { applyMigration, planMigration, readMentions } from './migrate.ts';
import { byText, CONFIG_FILE, type Diagnostic, type Repo, UserError, WORKFLOWS } from './types.ts';
import { diff, write } from './write.ts';

declare const __VERSION__: string;

const HELP = `wfnest: keep each GitHub Actions workflow next to its service

Usage: wfnest <command> [options]

  init       create ${CONFIG_FILE}               --scope-paths
  build      write the flat files           --dry-run
  check      fail if they are out of date
  list       show workflows by service      --json
  migrate    move existing workflows        --write, --map <file>=<dir>, --skip <file>, --keep-names

  --root <dir>   repo root (default: found from the current directory)
  --help, --version

migrate only shows a preview until you add --write.
`;

const OPTIONS = {
  root: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  'dry-run': { type: 'boolean' },
  json: { type: 'boolean' },
  write: { type: 'boolean' },
  map: { type: 'string', multiple: true },
  skip: { type: 'string', multiple: true },
  'keep-names': { type: 'boolean' },
  'scope-paths': { type: 'boolean' },
} as const;

const ALLOWED: Record<string, string[]> = {
  init: ['scope-paths'],
  build: ['dry-run'],
  check: [],
  list: ['json'],
  migrate: ['write', 'map', 'skip', 'keep-names'],
};

export interface Io {
  out(line: string): void;
  err(line: string): void;
  env: Record<string, string | undefined>;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Returns the exit code: 0 for success, 1 for a failed check or bad workflows, 2 for wrong usage. */
export function run(argv: string[], io: Io): number {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    io.err(`wfnest: ${(error as Error).message}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) return io.out(__VERSION__), 0;
  const [command, ...extra] = positionals;
  if (values.help || !command) return io.out(HELP), values.help ? 0 : 2;
  const allowed = Object.hasOwn(ALLOWED, command) ? ALLOWED[command]! : undefined;
  if (!allowed) return io.err(`wfnest: unknown command "${command}". Try wfnest --help`), 2;
  const wrong = Object.keys(values).find((v) => v !== 'root' && !allowed.includes(v));
  if (wrong) return io.err(`wfnest: ${command} has no option --${wrong}`), 2;
  if (extra.length) return io.err(`wfnest: unexpected argument "${extra[0]}"`), 2;

  try {
    const root = values.root === undefined ? findRoot(process.cwd()) : resolve(values.root);
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new UserError(`${root} is not a directory`);
    if (command === 'init') return init(root, values['scope-paths'] ?? false, io);
    const config = loadConfig(root);
    if (command === 'migrate') {
      return migrate(root, config, { map: values.map ?? [], skip: values.skip ?? [], keepNames: values['keep-names'] ?? false, write: values.write ?? false }, io);
    }
    const repo = readRepo(root, config);
    const compiled = compile(repo, config);
    if (command === 'list') return list(repo, compiled, values.json ?? false, io);
    return build(root, repo, compiled, { check: command === 'check', dryRun: values['dry-run'] ?? false }, io);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    io.err(`wfnest: ${error.message}`);
    return 1;
  }
}

/** Prints problems, as annotations inside GitHub Actions. Returns true if any is an error. */
function printDiagnostics(diagnostics: Diagnostic[], io: Io): boolean {
  const escape = (s: string): string => s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  for (const { level, file, message } of diagnostics) {
    if (io.env.GITHUB_ACTIONS === 'true') {
      io.out(`::${level} file=${escape(file).replaceAll(':', '%3A').replaceAll(',', '%2C')}::${escape(message)}`);
    } else {
      io.err(`${level}: ${file}: ${message}`);
    }
  }
  return diagnostics.some((d) => d.level === 'error');
}

function build(root: string, repo: Repo, compiled: Compiled, { check, dryRun }: { check: boolean; dryRun: boolean }, io: Io): number {
  if (printDiagnostics(compiled.diagnostics, io)) {
    if (!check) io.err('Nothing was written.');
    return 1;
  }
  const changes = diff(repo, compiled);
  if (check) {
    const problem = { create: 'is missing', update: 'is out of date', delete: 'has no source anymore' };
    printDiagnostics(changes.map((c) => ({ level: 'error', file: c.source ?? `${WORKFLOWS}/${c.file}`, message: `${WORKFLOWS}/${c.file} ${problem[c.kind]}` })), io);
    if (changes.length) return io.err('Run "npx wfnest build" and commit the result.'), 1;
    io.out(`${plural(compiled.outputs.length, 'workflow')} up to date`);
    return 0;
  }
  if (!dryRun && changes.length) write(root, compiled, changes);
  for (const { kind, file } of changes) io.out(`${{ create: '+', update: '~', delete: '-' }[kind]} ${WORKFLOWS}/${file}`);
  const same = compiled.outputs.length - changes.filter((c) => c.kind !== 'delete').length;
  if (!compiled.outputs.length) io.out('No workflows found next to a service. Try: wfnest migrate');
  else io.out(`${plural(changes.length, 'change')}${dryRun ? ' (dry run)' : ''}, ${same} already up to date`);
  return 0;
}

function list(repo: Repo, compiled: Compiled, json: boolean, io: Io): number {
  if (json) {
    io.out(JSON.stringify({
      workflows: compiled.outputs.map((o) => ({ source: o.source.path, service: o.source.dir, name: o.name, output: `${WORKFLOWS}/${o.file}` })),
      handwritten: compiled.handwritten.map((f) => `${WORKFLOWS}/${f}`),
    }, null, 2));
    return printDiagnostics(compiled.diagnostics.filter((d) => d.level === 'error'), { ...io, out: io.err }) ? 1 : 0;
  }
  const groups = new Map<string, [string, string][]>();
  for (const o of compiled.outputs) groups.set(o.source.dir, [...(groups.get(o.source.dir) ?? []), [o.source.file, o.file]]);
  const sorted = [...groups].sort(([a], [b]) => byText(a, b));
  if (compiled.handwritten.length) sorted.push([`${WORKFLOWS} (hand-written)`, compiled.handwritten.map((f) => [f, ''])]);
  for (const [title, rows] of sorted) {
    io.out(title);
    const width = Math.max(...rows.map(([file]) => file.length));
    rows.forEach(([file, output], i) => {
      io.out(`${i === rows.length - 1 ? '└─' : '├─'} ${output ? `${file.padEnd(width)}  → ${output}` : file}`);
    });
  }
  if (!repo.sources.length && !repo.flat.length) io.out('No workflows found.');
  return printDiagnostics(compiled.diagnostics, io) ? 1 : 0;
}

function init(root: string, scopePaths: boolean, io: Io): number {
  if (existsSync(join(root, CONFIG_FILE))) throw new UserError(`${CONFIG_FILE} already exists`);
  const sources = detectSources(root);
  writeFileSync(join(root, CONFIG_FILE), configText(sources, scopePaths));
  io.out(`Created ${CONFIG_FILE}`);
  const dirs = serviceDirs(root, sources);
  io.out(dirs.length ? `Found ${plural(dirs.length, 'service')}: ${dirs.slice(0, 8).join(', ')}${dirs.length > 8 ? ', …' : ''}` : `Found no services. Edit "sources" in ${CONFIG_FILE}`);
  if (scopePaths) io.err(`warning: ${SCOPE_WARNING}`);
  const repo = readRepo(root, { ...DEFAULTS, sources: sources.length ? sources : DEFAULTS.sources });
  if (repo.sources.length) {
    io.out(`Already next to a service (exclude templates with "!<dir>" under sources):`);
    for (const { path } of repo.sources) io.out(`  ${path}`);
  }
  io.out(repo.sources.length ? 'Next: npx wfnest build --dry-run' : 'Next: npx wfnest migrate');
  return 0;
}

function migrate(root: string, loaded: Config, options: { map: string[]; skip: string[]; keepNames: boolean; write: boolean }, io: Io): number {
  const hasConfig = existsSync(join(root, CONFIG_FILE));
  const detected = hasConfig ? loaded.sources : detectSources(root);
  const config = { ...loaded, sources: detected.length ? detected : DEFAULTS.sources };
  const services = likelyServices(root, config.sources);
  const map: Record<string, string> = {};
  for (const entry of options.map) {
    const [, file, dir] = /^([^=]+)=(.+?)\/*$/.exec(entry) ?? [];
    if (!file || !dir) throw new UserError(`--map ${entry}: use <file>=<dir>`);
    if (!serviceDirs(root, config.sources).includes(dir)) throw new UserError(`--map ${entry}: ${dir} is not one of the sources`);
    map[file] = dir;
  }
  const repo = readRepo(root, config);
  const mentions = options.keepNames ? [] : readMentions(root, repo.flat.map((f) => f.file));
  const plan = planMigration(repo, config, { services, map, skip: options.skip, keepNames: options.keepNames, mentions });

  for (const move of plan.moves) {
    io.out(`${WORKFLOWS}/${move.file}`);
    io.out(`  → ${move.to}  (${move.reason})`);
    io.out(`  ⇒ ${WORKFLOWS}/${move.output}`);
    for (const note of move.kept) io.out(`    ${note}`);
  }
  if (plan.stays.length) {
    io.out(`${plan.moves.length ? '\n' : ''}Staying in ${WORKFLOWS}:`);
    for (const { file, reason } of plan.stays) io.out(`  ${file}  (${reason})`);
  }
  if (plan.moves.length) io.out('');
  printDiagnostics(plan.compiled.diagnostics, io);
  if (config.scopePaths && plan.moves.length) io.err(`warning: ${SCOPE_WARNING}`);
  if (!plan.moves.length) return io.out('Nothing to move.'), 0;
  if (!options.write) return io.out(`${plural(plan.moves.length, 'workflow')} would move. Run again with --write to do it.`), 0;

  applyMigration(root, plan, configText(config.sources, false));
  const written = loadConfig(root);
  const after = readRepo(root, written);
  const compiled = compile(after, written);
  write(root, compiled, diff(after, compiled));
  io.out(`${plural(plan.moves.length, 'workflow')} moved. Review with: git status`);
  return 0;
}
