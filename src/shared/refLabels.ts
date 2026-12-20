/**
 * The labels the log shows for the refs of a commit.
 * This file must not import 'vscode', Node or DOM APIs: both sides compile it.
 */
import { Strings } from '../strings';
import type { LogRef } from './logProtocol';

export interface RefLabel {
  text: string;
  kind: 'detached' | 'current' | 'local' | 'remote' | 'tag';
  /** For a remote branch: the text without the remote (`../feature/x`), shown when the label is cut. */
  short?: string;
}

/** The part of a remote branch name in front of the first slash, i.e. the remote. */
const remoteOf = (name: string): string => name.slice(0, name.indexOf('/'));
/** The part of a remote branch name behind the first slash, i.e. the branch on the remote. */
const branchOf = (name: string): string => name.slice(name.indexOf('/') + 1);

/**
 * Position of a ref among the others (GitLabelComparator): HEAD, the current branch, master or main,
 * origin/master or origin/main, the other local branches, the other remote branches, the tags.
 */
function rank(ref: LogRef): number {
  switch (ref.kind) {
    case 'head':
      return 0;
    case 'local':
      return ref.current ? 1 : ref.name === 'master' || ref.name === 'main' ? 2 : 4;
    case 'remote':
      return ref.name === 'origin/master' || ref.name === 'origin/main' ? 3 : 5;
    case 'tag':
      return 6;
  }
}

function compareRefs(a: LogRef, b: LogRef): number {
  return rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** The remote branch here that a local branch shares its label with (GitRefManager.createTrackedGroup). */
function trackedRemote(local: LogRef, remotes: readonly LogRef[], upstreamOf?: UpstreamOf): LogRef | undefined {
  const upstream = upstreamOf?.(local.name);
  if (upstream !== undefined) {
    const tracked = remotes.find((remote) => remote.name === upstream);
    if (tracked) {
      return tracked;
    }
  }
  // Otherwise a remote branch of the same name, origin first.
  const candidates = remotes.filter((remote) => branchOf(remote.name) === local.name);
  return candidates.find((remote) => remoteOf(remote.name) === 'origin') ?? candidates[0];
}

/** The remote branch a local branch tracks (`origin/main`), if known. */
export type UpstreamOf = (localBranch: string) => string | undefined;

/**
 * Labels for the refs of a commit, in the order of the original (GitRefManager.groupForTable): a detached HEAD, the
 * current branch, the branches that have their remote branch here, then the rest sorted as in `rank` and by name.
 * A local branch and the remote branch it tracks share one label: `origin & main`.
 */
export function refLabels(refs: readonly LogRef[], upstreamOf?: UpstreamOf): RefLabel[] {
  const sorted = [...refs].sort(compareRefs);
  const remotes = sorted.filter((ref) => ref.kind === 'remote');
  const merged = new Set<LogRef>();
  const tracked = new Map<LogRef, RefLabel>();
  const labelOf = (ref: LogRef): RefLabel => {
    if (ref.kind === 'head') {
      return { text: Strings.logDetachedHead, kind: 'detached' };
    }
    if (ref.kind === 'local') {
      const remote = trackedRemote(ref, remotes, upstreamOf);
      if (remote) {
        merged.add(remote);
      }
      const text = remote ? `${remoteOf(remote.name)} & ${ref.name}` : ref.name;
      return { text, kind: ref.current ? 'current' : 'local' };
    }
    if (ref.kind === 'remote') {
      return {
        text: ref.name,
        kind: 'remote',
        short: ref.name.includes('/') ? `../${branchOf(ref.name)}` : undefined,
      };
    }
    return { text: ref.name, kind: 'tag' };
  };
  const locals = sorted.filter((ref) => ref.kind === 'local');
  for (const ref of locals) {
    if (trackedRemote(ref, remotes, upstreamOf)) {
      tracked.set(ref, labelOf(ref));
    }
  }
  const labels: RefLabel[] = [];
  const done = new Set<LogRef>();
  const add = (ref: LogRef, label: RefLabel = labelOf(ref)): void => {
    labels.push(label);
    done.add(ref);
  };
  for (const ref of sorted.filter((candidate) => candidate.kind === 'head')) {
    add(ref);
  }
  const current = locals.find((ref) => ref.current);
  if (current) {
    add(current, tracked.get(current));
  }
  for (const [ref, label] of tracked) {
    if (!done.has(ref)) {
      add(ref, label);
    }
  }
  for (const ref of sorted) {
    if (!done.has(ref) && !merged.has(ref)) {
      add(ref);
    }
  }
  return labels;
}

/** One label of the compact references view: the name of the first group and an icon per kind of ref. */
export interface CompactRefLabel {
  /** Empty when the commit only has tags: tag names are not shown in the table (SHOW_TAG_NAMES is off). */
  text: string;
  /** Kind of the first label, for its color. */
  kind: RefLabel['kind'];
  /** The icons: one per kind, two for a kind with several refs (SimpleRefGroup.getColors). */
  icons: RefLabel['kind'][];
  /** All labels, for the tooltip. */
  all: RefLabel[];
  /** The short form of the text, as in `RefLabel`. */
  short?: string;
}

/**
 * The refs of a commit in the compact references view, the default of the original
 * (COMPACT_REFERENCES_VIEW, SimpleRefGroup.buildGroups): a detached HEAD on its own, then one label with the name
 * of the first group and the icons of all refs.
 */
export function compactRefLabels(refs: readonly LogRef[], upstreamOf?: UpstreamOf): CompactRefLabel[] {
  const labels = refLabels(refs, upstreamOf);
  const result: CompactRefLabel[] = [];
  const head = labels[0]?.kind === 'detached' ? labels.shift() : undefined;
  if (head) {
    result.push({ text: head.text, kind: head.kind, icons: [head.kind], all: [head] });
  }
  const [first] = labels;
  if (first) {
    const icons: RefLabel['kind'][] = [];
    for (const kind of ['current', 'local', 'remote', 'tag'] as const) {
      const count = labels.filter((label) => label.kind === kind).length;
      icons.push(...(count > 1 ? [kind, kind] : count === 1 ? [kind] : []));
    }
    result.push({
      text: first.kind === 'tag' ? '' : first.text,
      kind: first.kind,
      icons,
      all: labels,
      short: first.short,
    });
  }
  return result;
}
