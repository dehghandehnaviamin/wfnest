import { isDeepStrictEqual } from 'node:util';
import {
  type Document, isAlias, isMap, isScalar, isSeq, type Pair, parseDocument, type Scalar, stringify, type YAMLMap,
} from 'yaml';

/**
 * Workflows are edited as text, at the exact positions the parser reports, so comments and
 * formatting survive. Each edit also records what it means for the parsed data. After editing,
 * the result is parsed again and compared with the expected data: a mismatch is an error,
 * never a silently wrong workflow.
 */
export interface Edit {
  start: number;
  end: number;
  text: string;
  changes: { path: (string | number)[]; value: unknown }[];
}

export interface Workflow {
  text: string;
  doc: Document;
  data: Record<string, unknown>;
}

export const PATH_EVENTS = ['push', 'pull_request', 'pull_request_target'];

export function parseWorkflow(text: string): Workflow {
  const doc = parseDocument(text, { version: '1.2', prettyErrors: true });
  if (doc.errors[0]) throw new Error(doc.errors[0].message.split('\n')[0]!.replace(/:$/, ''));
  const data: unknown = doc.toJS();
  if (!isMap(doc.contents) || typeof data !== 'object' || data === null || !('on' in data) || !('jobs' in data)) {
    throw new Error('not a workflow: "on" and "jobs" are required');
  }
  return { text, doc, data: data as Record<string, unknown> };
}

export function applyEdits(workflow: Workflow, edits: Edit[]): string {
  let { text } = workflow;
  const expected = structuredClone(workflow.data);
  for (const edit of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }
  for (const { path, value } of edits.flatMap((e) => e.changes)) setIn(expected, path, value);

  let actual: unknown;
  try {
    actual = parseWorkflow(text).data;
  } catch (error) {
    throw new Error(`could not be rewritten safely (${(error as Error).message}). Try a simpler YAML layout`);
  }
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error('could not be rewritten safely, probably because of YAML anchors. Try writing the values out');
  }
  return text;
}

function setIn(target: unknown, path: (string | number)[], value: unknown): void {
  let node = target as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  node[path.at(-1)!] = value;
}

export function pairOf(map: unknown, key: string): Pair | undefined {
  return isMap(map) ? map.items.find((item) => isScalar(item.key) && item.key.value === key) : undefined;
}

/** Replaces a scalar, keeping its quote style. */
export function replaceScalar(workflow: Workflow, node: Scalar, value: string, path: (string | number)[]): Edit {
  const [start, end] = node.range!;
  return {
    start,
    end: trimEnd(workflow.text, start, end),
    text: quote(value, node.type),
    changes: [{ path, value }],
  };
}

function trimEnd(text: string, start: number, end: number): number {
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  return end;
}

const single = (value: string): string => `'${value.replaceAll("'", "''")}'`;

export function quote(value: string, style?: string | null): string {
  if (/[\n\t]/.test(value) || style === 'QUOTE_DOUBLE') return JSON.stringify(value);
  if (style === 'QUOTE_SINGLE') return single(value);
  const plain = stringify(value, { lineWidth: 0 }).trimEnd();
  return plain === value && /[,[\]{}]/.test(value) ? single(value) : plain;
}

export function nameEdit(workflow: Workflow, name: string): Edit | undefined {
  if (workflow.data.name === name) return undefined;
  const pair = pairOf(workflow.doc.contents, 'name');
  if (pair && isScalar(pair.value) && pair.value.value !== null) {
    return replaceScalar(workflow, pair.value, name, ['name']);
  }
  if (pair) throw new Error('"name" must be plain text');
  const first = (workflow.doc.contents as YAMLMap).items[0]!.key as Scalar;
  const start = first.range![0];
  return { start, end: start, text: `name: ${quote(name)}\n`, changes: [{ path: ['name'], value: name }] };
}

const escapeGlob = (dir: string): string => dir.replace(/[\\*?+[\]!]/g, '\\$&');

/**
 * Adds `paths: [<dir>/**]` to push and pull request triggers that have no path filter.
 * Tag-only pushes are left alone: GitHub does not evaluate path filters for tags.
 */
export function pathFilterEdits(workflow: Workflow, dir: string): Edit[] {
  const { text, doc } = workflow;
  const value = [`${escapeGlob(dir)}/**`];
  const item = single(value[0]!);
  const pair = pairOf(doc.contents, 'on')!;
  const on = pair.value;
  const block = (indent: number): string => `paths:\n${' '.repeat(indent + 2)}- ${item}`;

  // `on: push` and `on: [push, pull_request]` have no place for filters, so they become a mapping.
  if (isScalar(on) || isSeq(on)) {
    const events = isSeq(on) ? on.items.map((i) => (isScalar(i) ? String(i.value) : '')) : [String(on.value)];
    if (!events.some((e) => PATH_EVENTS.includes(e))) return [];
    if (events.includes('')) throw new Error('scopePaths: "on" uses YAML anchors. Write the events out');
    const scoped = (e: string): boolean => PATH_EVENTS.includes(e);
    return [
      {
        start: afterColon(text, pair),
        end: trimEnd(text, on.range![0], on.range![1]),
        text: events.map((e) => `\n  ${e}:${scoped(e) ? `\n    ${block(4)}` : ''}`).join(''),
        changes: [{ path: ['on'], value: Object.fromEntries(events.map((e) => [e, scoped(e) ? { paths: value } : null])) }],
      },
    ];
  }
  if (!isMap(on)) throw new Error('scopePaths: "on" uses a YAML anchor. Write the events out');

  const edits: Edit[] = [];
  for (const event of on.items) {
    const name = isScalar(event.key) ? String(event.key.value) : '';
    if (!PATH_EVENTS.includes(name)) continue;
    const filters = (workflow.data.on as Record<string, unknown>)[name];
    if (filters !== null && typeof filters !== 'object') throw new Error(`"on.${name}" must be a mapping`);
    const keys = Object.keys(filters ?? {});
    if (keys.includes('paths') || keys.includes('paths-ignore')) continue;
    const tagsOnly = keys.some((k) => k.startsWith('tags')) && !keys.some((k) => k.startsWith('branches'));
    if (name === 'push' && tagsOnly) continue;

    const node = event.value;
    if (isAlias(node)) throw new Error(`scopePaths: "on.${name}" uses a YAML anchor. Write "paths" yourself`);
    const at = { path: ['on', name], value: { ...filters, paths: value } };
    if (filters === null) {
      const keyEnd = (event.key as Scalar).range![1];
      const bare = on.flow && !/^\s*:/.test(text.slice(keyEnd)); // `{ push, pull_request }`
      const start = bare ? keyEnd : isScalar(node) && node.source ? node.range![0] : afterColon(text, event);
      const end = isScalar(node) && node.source ? node.range![1] : start;
      const column = columnOf(text, (event.key as Scalar).range![0]);
      const inserted = on.flow ? `${bare ? ':' : ''} { paths: [${item}] }` : `\n${' '.repeat(column + 2)}${block(column + 2)}`;
      edits.push({ start, end, text: inserted, changes: [at] });
    } else if (isMap(node) && node.flow) {
      const start = text.indexOf('{', node.range![0]) + 1;
      const inserted = node.items.length ? ` paths: [${item}],` : ` paths: [${item}] `;
      edits.push({ start, end: start, text: inserted, changes: [at] });
    } else if (isMap(node)) {
      const start = (node.items[0]!.key as Scalar).range![0];
      const column = columnOf(text, start);
      edits.push({ start, end: start, text: `${block(column)}\n${' '.repeat(column)}`, changes: [at] });
    }
  }
  return edits;
}

function afterColon(text: string, pair: Pair): number {
  return text.indexOf(':', (pair.key as Scalar).range![1]) + 1;
}

function columnOf(text: string, offset: number): number {
  return offset - (text.lastIndexOf('\n', offset - 1) + 1);
}
