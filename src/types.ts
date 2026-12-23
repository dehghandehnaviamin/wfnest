/** A workflow that lives next to its service. All paths use forward slashes and start at the repo root. */
export interface Source {
  path: string;
  /** Service directory, for example `apps/api`. */
  dir: string;
  /** File name, for example `test.yml`. */
  file: string;
  text: string;
}

/** A file directly inside the root `.github/workflows`. */
export interface Flat {
  file: string;
  text: string;
}

export interface Repo {
  sources: Source[];
  flat: Flat[];
  /** Text of `.github/workflows/actions.lock`, when there is one. */
  lock?: string;
  exists(path: string): boolean;
}

export interface Diagnostic {
  level: 'error' | 'warning';
  file: string;
  message: string;
}

export interface Output {
  file: string;
  text: string;
  source: Source;
  originalName: string | undefined;
  name: string;
}

export const WORKFLOWS = '.github/workflows';
export const CONFIG_FILE = 'wfnest.yml';

/** Same order on every OS and locale. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const toLf = (text: string): string => text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');

export class UserError extends Error {}
