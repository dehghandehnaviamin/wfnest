import { isMap, isScalar, isSeq, type Scalar } from 'yaml';
import { pairOf, PATH_EVENTS, type Workflow } from './transform.ts';

export interface Reference {
  /**
   * job: a reusable workflow call. step: a local action. workflow-name: an entry of
   * `on.workflow_run.workflows`. path: a workflow file inside `paths` or `paths-ignore`.
   */
  kind: 'job' | 'step' | 'workflow-name' | 'path';
  node: Scalar;
  value: string;
  path: (string | number)[];
}

/** `./x` and `$/x` both point into this repository. */
export const LOCAL = /^(\.\/|\$\/)(.*)$/s;
const WORKFLOW_PATH = /^!?\.github\/workflows\/[^/*?[\]]+\.ya?ml$/;

export function findReferences({ doc }: Workflow): Reference[] {
  const found: Reference[] = [];
  const add = (kind: Reference['kind'], node: unknown, path: (string | number)[], test?: RegExp): void => {
    if (isScalar(node) && typeof node.value === 'string' && (!test || test.test(node.value))) {
      found.push({ kind, node, value: node.value, path });
    }
  };
  const list = (kind: Reference['kind'], node: unknown, path: string[], test?: RegExp): void => {
    if (isSeq(node)) node.items.forEach((item, i) => add(kind, item, [...path, i], test));
    else add(kind, node, path, test);
  };

  const on = pairOf(doc.contents, 'on')?.value;
  list('workflow-name', pairOf(pairOf(on, 'workflow_run')?.value, 'workflows')?.value, ['on', 'workflow_run', 'workflows']);
  for (const event of PATH_EVENTS) {
    for (const key of ['paths', 'paths-ignore']) {
      list('path', pairOf(pairOf(on, event)?.value, key)?.value, ['on', event, key], WORKFLOW_PATH);
    }
  }

  const jobs = pairOf(doc.contents, 'jobs')?.value;
  for (const job of isMap(jobs) ? jobs.items : []) {
    const id = String(isScalar(job.key) ? job.key.value : job.key);
    add('job', pairOf(job.value, 'uses')?.value, ['jobs', id, 'uses'], LOCAL);
    const steps = pairOf(job.value, 'steps')?.value;
    if (isSeq(steps)) {
      steps.items.forEach((step, i) => add('step', pairOf(step, 'uses')?.value, ['jobs', id, 'steps', i, 'uses'], LOCAL));
    }
  }
  return found;
}
