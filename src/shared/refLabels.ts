/**
 * The labels the log shows for the refs of a commit.
 * This file must not import 'vscode', Node or DOM APIs: both sides compile it.
 */
import type { LogRef } from './logProtocol';

export interface RefLabel {
  text: string;
  kind: 'current' | 'local' | 'remote' | 'tag';
  /** For a remote branch: the text without the remote (`../feature/x`), shown when the label is cut. */
  short?: string;
}

/** The part of a remote branch name in front of the first slash, i.e. the remote. */
const remoteOf = (name: string): string => name.slice(0, name.indexOf('/'));
/** The part of a remote branch name behind the first slash, i.e. the branch on the remote. */
const branchOf = (name: string): string => name.slice(name.indexOf('/') + 1);

/**
 * Labels for the refs of a commit, in the order of the original: local branches (with HEAD), remote branches,
 * tags. A local branch and the remote branches of the same name share one label: `origin & main`.
 */
export function refLabels(refs: readonly LogRef[]): RefLabel[] {
  const labels: RefLabel[] = [];
  const remotes = refs.filter((ref) => ref.kind === 'remote');
  const merged = new Set<LogRef>();
  for (const ref of refs) {
    if (ref.kind === 'local') {
      const tracking = remotes.filter((remote) => branchOf(remote.name) === ref.name);
      tracking.forEach((remote) => merged.add(remote));
      const names = [...tracking.map((remote) => remoteOf(remote.name)), ref.name];
      labels.push({ text: names.join(' & '), kind: ref.current ? 'current' : 'local' });
    } else if (ref.kind === 'head') {
      labels.push({ text: 'HEAD', kind: 'current' });
    }
  }
  for (const ref of remotes) {
    if (!merged.has(ref)) {
      labels.push({
        text: ref.name,
        kind: 'remote',
        short: ref.name.includes('/') ? `../${branchOf(ref.name)}` : undefined,
      });
    }
  }
  for (const ref of refs) {
    if (ref.kind === 'tag') {
      labels.push({ text: ref.name, kind: 'tag' });
    }
  }
  return labels;
}
