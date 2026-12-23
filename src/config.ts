import { parseDocument } from 'yaml';
import { CONFIG_FILE, UserError } from './types.ts';

export interface Override {
  file?: string;
  name?: string;
}

export interface Config {
  sources: string[];
  scopePaths: boolean;
  name: string;
  overrides: Record<string, Override>;
}

export const DEFAULTS: Config = {
  sources: ['apps/*', 'packages/*', 'services/*'],
  scopePaths: false,
  name: '{dir} / {name}',
  overrides: {},
};

const PLACEHOLDERS = ['dir', 'path', 'name', 'file'];

export function parseConfig(text: string): Config {
  const fail = (message: string): never => {
    throw new UserError(`${CONFIG_FILE}: ${message}`);
  };
  const doc = parseDocument(text);
  if (doc.errors[0]) fail(doc.errors[0].message);
  const raw: unknown = doc.toJS() ?? {};
  if (!isRecord(raw)) return fail('must be a mapping');

  for (const key of Object.keys(raw)) {
    if (!(key in DEFAULTS)) fail(`unknown key "${key}" (known: ${Object.keys(DEFAULTS).join(', ')})`);
  }
  const config: Config = { ...DEFAULTS, overrides: {} };

  if (raw.sources !== undefined) {
    if (!Array.isArray(raw.sources) || !raw.sources.length || !raw.sources.every((s) => typeof s === 'string' && s)) {
      return fail('sources must be a list of directory patterns');
    }
    config.sources = raw.sources.map((source: string) => {
      const clean = source.replace(/^(!?)(?:\.\/)+/, '$1').replace(/\/+$/, '');
      if (/^!?\//.test(clean) || clean.split('/').includes('..') || clean.includes('\\')) {
        fail(`sources: "${source}" must be relative to the repo root and use forward slashes`);
      }
      if (clean === '' || clean === '.') fail('sources: the repo root cannot be a source');
      return clean;
    });
  }
  if (raw.scopePaths !== undefined) {
    if (typeof raw.scopePaths !== 'boolean') return fail('scopePaths must be true or false');
    config.scopePaths = raw.scopePaths;
  }
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || !raw.name.trim()) return fail('name must be a non-empty string');
    for (const [, key] of raw.name.matchAll(/\{(\w+)\}/g)) {
      if (!PLACEHOLDERS.includes(key!)) fail(`name: unknown placeholder {${key}}`);
    }
    config.name = raw.name;
  }
  if (raw.overrides != null) {
    if (!isRecord(raw.overrides)) return fail('overrides must be a mapping of source path to { file, name }');
    for (const [path, value] of Object.entries(raw.overrides)) {
      if (!isRecord(value)) return fail(`overrides: "${path}" must be a mapping`);
      for (const [key, entry] of Object.entries(value)) {
        if (key !== 'file' && key !== 'name') fail(`overrides: "${path}" has unknown key "${key}"`);
        if (typeof entry !== 'string' || !entry) fail(`overrides: "${path}": ${key} must be a non-empty string`);
      }
      const override = value as Override;
      if (override.file !== undefined && !/^[^/\\]+\.ya?ml$/.test(override.file)) {
        fail(`overrides: "${path}": file must be a plain file name ending in .yml or .yaml`);
      }
      config.overrides[path.replace(/^\.\//, '')] = override;
    }
  }
  return config;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
