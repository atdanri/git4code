import * as path from 'node:path';
import { runGit, type GitSource } from '../git/exec';
import { loadFileHistory } from '../history/fileHistory';
import {
  parseRefName,
  type CommitDetails,
  type CommitFile,
  type FileStatus,
  type LogCommit,
  type LogCursor,
  type LogFilters,
  type LogRef,
} from '../shared/logProtocol';

// %x00 between the fields and behind the last one; git adds a newline between commits.
const COMMIT_FORMAT = ['%H', '%P', '%an', '%ae', '%cn', '%at', '%ct', '%D', '%s']
  .map((field) => `${field}%x00`)
  .join('');
const COMMIT_FIELDS = 9;
/** Options of every log: the format above, full ref names, and messages in UTF-8 whatever their encoding (GitLogUtil). */
const LOG_OUTPUT = [`--format=${COMMIT_FORMAT}`, '--decorate=full', '--encoding=UTF-8'];

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Refs from `%D` with --decorate=full: `HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main`. */
function parseDecoration(decoration: string): LogRef[] {
  const refs: LogRef[] = [];
  for (const entry of decoration.split(', ')) {
    if (entry === '') {
      continue;
    }
    const current = entry.startsWith('HEAD -> ');
    const ref = parseRefName(entry.replace(/^HEAD -> |^tag: /, ''));
    // origin/HEAD only repeats the default branch of the remote.
    if (!ref || (ref.kind === 'remote' && ref.name.endsWith('/HEAD'))) {
      continue;
    }
    refs.push(current ? { ...ref, current: true } : ref);
  }
  return refs;
}

function parseCommits(output: string, root: string): LogCommit[] {
  const fields = output.split('\0');
  const commits: LogCommit[] = [];
  for (let i = 0; i + COMMIT_FIELDS <= fields.length; i += COMMIT_FIELDS) {
    const [
      hash = '',
      parents = '',
      author = '',
      authorEmail = '',
      committer = '',
      time = '',
      commitTime = '',
      decoration = '',
      subject = '',
    ] = fields.slice(i, i + COMMIT_FIELDS);
    commits.push({
      root,
      hash: hash.trim(),
      parents: parents === '' ? [] : parents.split(' '),
      author,
      authorEmail,
      committer,
      authorTime: Number(time),
      commitTime: Number(commitTime),
      subject,
      refs: parseDecoration(decoration),
    });
  }
  return commits;
}

/** The commit a revision (hash, branch, tag) names; undefined if there is none. */
export async function resolveCommit(source: GitSource, revision: string): Promise<string | undefined> {
  try {
    const hash = await runGit(source, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]);
    return hash.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Where the log starts: the branch of the filter, or all branches and tags. */
function startArgs(filters: LogFilters, intactRefs?: readonly string[]): string[] {
  if (filters.branch !== '') {
    return [filters.branch];
  }
  return intactRefs ? ['HEAD', ...intactRefs] : ['HEAD', '--branches', '--remotes', '--tags'];
}

/**
 * The branches, remote branches and tags whose commit object exists. A ref to a missing object (after a gc, in a
 * broken clone) makes `git log --branches` fail altogether; the original ignores such a ref (GitLogProviderTest).
 */
async function intactRefNames(source: GitSource, signal?: AbortSignal): Promise<string[]> {
  const refs = (
    await runGit(
      source,
      ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'],
      { signal },
    )
  )
    .split(/\r?\n/)
    .flatMap((line) => {
      const space = line.indexOf(' ');
      return space > 0 ? [{ object: line.slice(0, space), name: line.slice(space + 1) }] : [];
    });
  if (refs.length === 0) {
    return [];
  }
  const checked = (
    await runGit(source, ['cat-file', '--batch-check'], {
      input: refs.map((ref) => `${ref.object}\n`).join(''),
      signal,
    })
  ).split(/\r?\n/);
  return refs.filter((_, index) => !checked[index]?.endsWith(' missing')).map((ref) => ref.name);
}

/** The options that select commits by text, user and date, and the order of the commits. */
function selectionArgs(filters: LogFilters): string[] {
  const args: string[] = [filters.topoOrder ? '--topo-order' : '--date-order'];
  if (filters.text !== '') {
    args.push(`--grep=${filters.text}`);
  }
  if (filters.user !== '') {
    args.push(`--author=${filters.regex ? escapeRegex(filters.user) : filters.user}`);
  }
  if (filters.text !== '' || filters.user !== '') {
    args.push(filters.regex ? '--extended-regexp' : '--fixed-strings');
    if (!filters.matchCase) {
      args.push('--regexp-ignore-case');
    }
  }
  if (filters.since !== undefined) {
    args.push(`--since=${new Date(filters.since).toISOString()}`);
  }
  if (filters.until !== undefined) {
    args.push(`--until=${new Date(filters.until).toISOString()}`);
  }
  return args;
}

/**
 * All options of a log with these filters. '--' always ends the revisions, so that a file named like a branch is not
 * taken for one. With paths, history simplification would hide commits; like the original (GitLogProvider) the full
 * history is shown, without the merges that do not matter for the paths.
 */
function filterArgs(filters: LogFilters, intactRefs?: readonly string[]): string[] {
  const history = filters.paths.length > 0 ? ['--full-history', '--simplify-merges'] : [];
  return [...selectionArgs(filters), ...history, ...startArgs(filters, intactRefs), '--', ...filters.paths];
}

/** File history across renames (GitFileHistory); every commit carries the path the file had there. */
async function loadFollowedFile(
  source: GitSource,
  filters: LogFilters,
  path: string,
  skip: number,
  limit: number,
  signal?: AbortSignal,
  intactRefs?: readonly string[],
): Promise<LogPage> {
  const request = { starts: startArgs(filters, intactRefs), path, filters: selectionArgs(filters), output: LOG_OUTPUT };
  const parse = (output: string): LogCommit[] => parseCommits(output, source.root);
  const page = await loadFileHistory(source, request, parse, skip, limit, signal);
  return {
    commits: page.entries.map(({ item, path }) => ({ ...item, path })),
    next: page.more ? skip + limit : undefined,
  };
}

export interface LogPage {
  commits: LogCommit[];
  /** `skip` of the following page; undefined: the log ends here. */
  next?: number;
  /**
   * Number of commits at the start of `commits` that are not part of the paged log: the commit a hash in the text
   * filter names. They do not count for `skip`.
   */
  pinned?: number;
}

/**
 * One page of the log (GitLogProvider): commits in date order, children before parents.
 * A text filter that is a commit hash also finds that commit, as in the original; it is pinned to the start of the
 * first page of a load (`first`).
 * `filters.follow` with a single path loads the history of that file across renames.
 */
export async function loadCommits(
  source: GitSource,
  filters: LogFilters,
  skip: number,
  limit: number,
  signal?: AbortSignal,
  first = skip === 0,
  intactRefs?: readonly string[],
): Promise<LogPage> {
  const [followed] = filters.paths;
  let page: LogPage;
  try {
    if (filters.follow && filters.paths.length === 1 && followed !== undefined) {
      page = await loadFollowedFile(source, filters, followed, skip, limit, signal, intactRefs);
    } else {
      // One commit more than asked for tells whether there is another page.
      const output = await runGit(
        source,
        ['log', ...LOG_OUTPUT, `--skip=${skip}`, `--max-count=${limit + 1}`, ...filterArgs(filters, intactRefs)],
        { signal },
      );
      const commits = parseCommits(output, source.root);
      page = { commits: commits.slice(0, limit), next: commits.length > limit ? skip + limit : undefined };
    }
  } catch (error) {
    if (
      intactRefs === undefined &&
      filters.branch === '' &&
      /bad object|missing object/i.test(error instanceof Error ? error.message : String(error))
    ) {
      return loadCommits(source, filters, skip, limit, signal, first, await intactRefNames(source, signal));
    }
    // git log fails in a repository without commits (no HEAD) and for a branch filter on a branch this repository
    // does not have; both mean an empty log. Checked only after a failure, which spares every page a git process.
    const start = filters.branch === '' ? 'HEAD' : filters.branch;
    if (!signal?.aborted && !(await resolveCommit(source, start))) {
      return { commits: [] };
    }
    throw error;
  }
  if (first && /^[0-9a-f]{7,40}$/i.test(filters.text)) {
    const hash = await resolveCommit(source, filters.text);
    if (hash && !page.commits.some((commit) => commit.hash === hash)) {
      const output = await runGit(source, ['log', ...LOG_OUTPUT, '--no-walk', hash], { signal });
      const single = parseCommits(output, source.root);
      page = { ...page, commits: [...single, ...page.commits], pinned: single.length };
    }
  }
  return page;
}

export interface RepositoryPage extends LogPage {
  root: string;
  /** The `skip` the page was loaded with. */
  skip: number;
}

/**
 * Merges one page per repository into one list, newest commit first by commit time (the order of the pages,
 * --date-order). Every repository keeps the order of its own log, so that children still come before their parents.
 * The list ends where a repository that has further commits runs out of loaded ones: what follows could be older than
 * those. A commit that several repositories contain (working trees of one repository) is listed once.
 */
export function mergeRepositoryPages(pages: readonly RepositoryPage[]): { commits: LogCommit[]; next?: LogCursor } {
  const position = pages.map(() => 0);
  const commits: LogCommit[] = [];
  const seen = new Set<string>();
  for (;;) {
    let best: { page: number; commit: LogCommit } | undefined;
    let ranDry = false;
    for (const [index, page] of pages.entries()) {
      const commit = page.commits[position[index] ?? 0];
      if (!commit) {
        ranDry ||= page.next !== undefined;
      } else if (!best || commit.commitTime > best.commit.commitTime) {
        // With equal times the repository that comes first wins, which keeps the result stable.
        best = { page: index, commit };
      }
    }
    if (!best || ranDry) {
      break;
    }
    position[best.page] = (position[best.page] ?? 0) + 1;
    if (!seen.has(best.commit.hash)) {
      seen.add(best.commit.hash);
      commits.push(best.commit);
    }
  }
  const next: LogCursor = {};
  for (const [index, page] of pages.entries()) {
    const consumed = position[index] ?? 0;
    if (consumed < page.commits.length) {
      // Pinned commits come first; they are not part of what `skip` counts.
      next[page.root] = page.skip + Math.max(0, consumed - (page.pinned ?? 0));
    } else if (page.next !== undefined) {
      next[page.root] = page.next;
    }
  }
  return Object.keys(next).length > 0 ? { commits, next } : { commits };
}

/**
 * The path filter of a log for one repository: the given absolute paths relative to its root.
 * An empty list means no filter (no paths given, or the root itself is one of them);
 * undefined means that none of the paths is in this repository, so it has nothing to show.
 */
export function repositoryPaths(root: string, absolutePaths: readonly string[]): string[] | undefined {
  if (absolutePaths.length === 0) {
    return [];
  }
  const relative = absolutePaths
    .map((absolute) => path.relative(root, absolute))
    .filter((candidate) => !candidate.startsWith('..') && !path.isAbsolute(candidate));
  if (relative.length === 0) {
    return undefined;
  }
  return relative.includes('') ? [] : relative.map((candidate) => candidate.split(path.sep).join('/'));
}

/** The refs of several repositories, each kind and name once; current if it is current in any repository. */
export function mergeRefs(lists: readonly (readonly LogRef[])[]): LogRef[] {
  const merged = new Map<string, LogRef>();
  for (const ref of lists.flat()) {
    const key = `${ref.kind}\n${ref.name}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, ref);
    } else if (ref.current && !existing.current) {
      merged.set(key, { ...existing, current: true });
    }
  }
  const order: Record<LogRef['kind'], number> = { head: 0, local: 1, remote: 2, tag: 3 };
  return [...merged.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
}

export interface LogRefs {
  refs: LogRef[];
  /** Changes whenever a ref is added, removed or moved. */
  signature: string;
}

/** All local branches, remote branches and tags, sorted by name within their kind. */
export async function loadRefs(source: GitSource): Promise<LogRefs> {
  const output = await runGit(source, [
    'for-each-ref',
    '--format=%(refname)%00%(HEAD)%00%(objectname)%00%(upstream:track)%00%(upstream:short)',
    'refs/heads',
    'refs/remotes',
    'refs/tags',
  ]);
  const refs: LogRef[] = [];
  for (const line of output.split('\n')) {
    const [name = '', head, , track = '', upstream = ''] = line.split('\0');
    const ref = parseRefName(name);
    // origin/HEAD only repeats the default branch of the remote; the branches tree of the original leaves it out.
    if (ref && !(ref.kind === 'remote' && ref.name.endsWith('/HEAD'))) {
      // Incoming and outgoing commits, shown next to the branch as in the branches tree of the original.
      const ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0);
      const behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
      refs.push({
        ...ref,
        ...(head === '*' ? { current: true } : {}),
        ...(ahead > 0 ? { ahead } : {}),
        ...(behind > 0 ? { behind } : {}),
        ...(ref.kind === 'local' && upstream !== '' ? { upstream } : {}),
      });
    }
  }
  return { refs, signature: output };
}

const STATUS: Record<string, FileStatus> = { A: 'added', D: 'deleted', R: 'renamed', C: 'added' };

/** Parses `--name-status -z`: `M\0path\0`, `R100\0old\0new\0`. */
export function parseNameStatus(output: string): CommitFile[] {
  const parts = output.split('\0');
  const files: CommitFile[] = [];
  for (let i = 0; i + 1 < parts.length;) {
    const code = (parts[i] ?? '').trim().charAt(0);
    if (code === 'R' || code === 'C') {
      const originalPath = parts[i + 1];
      const path = parts[i + 2];
      if (path !== undefined) {
        files.push(code === 'R' ? { path, originalPath, status: 'renamed' } : { path, status: 'added' });
      }
      i += 3;
    } else {
      const path = parts[i + 1];
      if (path !== undefined) {
        files.push({ path, status: STATUS[code] ?? 'modified' });
      }
      i += 2;
    }
  }
  return files;
}

async function commitFiles(source: GitSource, hash: string, signal?: AbortSignal): Promise<CommitFile[]> {
  const output = await runGit(
    source,
    ['diff-tree', '--no-commit-id', '-r', '-M', '--root', '--name-status', '-z', '--diff-merges=first-parent', hash],
    { signal },
  );
  return parseNameStatus(output);
}

/**
 * The files changed by any of the commits (given newest first), each file once.
 * A file keeps the state of the newest commit that touched it; a file one of the commits added counts as added,
 * and is left out if a later one deletes it again.
 */
export async function loadCombinedFiles(source: GitSource, hashes: readonly string[]): Promise<CommitFile[]> {
  const perCommit = await Promise.all(hashes.map((hash) => commitFiles(source, hash)));
  const combined = new Map<string, CommitFile>();
  // Oldest first, so that newer commits overwrite.
  for (const files of [...perCommit].reverse()) {
    for (const file of files) {
      const earlier = combined.get(file.originalPath ?? file.path);
      combined.delete(file.originalPath ?? file.path);
      const change = combineChanges(earlier, file);
      if (change) {
        combined.set(change.path, change);
      }
    }
  }
  return [...combined.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** The change in sum of a file changed by an earlier and then by a later commit; undefined: no change. */
export function combineChanges(earlier: CommitFile | undefined, later: CommitFile): CommitFile | undefined {
  if (!earlier) {
    return later;
  }
  switch (later.status) {
    case 'deleted':
      if (earlier.status === 'added') {
        return undefined;
      }
      // A renamed file that is deleted afterwards is gone from where it was in the beginning.
      return { path: earlier.originalPath ?? later.path, status: 'deleted' };
    case 'added':
      return earlier.status === 'deleted' ? { path: later.path, status: 'modified' } : later;
    default: {
      // Modified or renamed again: the file keeps where it came from.
      if (earlier.status === 'added') {
        return { path: later.path, status: 'added' };
      }
      const originalPath = earlier.originalPath ?? later.originalPath;
      return originalPath === undefined || originalPath === later.path
        ? { path: later.path, status: 'modified' }
        : { path: later.path, originalPath, status: 'renamed' };
    }
  }
}

/** Message, author, committer and the files a commit changed against its first parent. */
export async function loadCommitDetails(source: GitSource, hash: string, signal?: AbortSignal): Promise<CommitDetails> {
  const [info, files] = await Promise.all([
    runGit(
      source,
      ['show', '--no-patch', '--encoding=UTF-8', '--format=%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%B', hash],
      { signal },
    ),
    commitFiles(source, hash, signal),
  ]);
  const [
    author = '',
    authorEmail = '',
    authorTime = '',
    committer = '',
    committerEmail = '',
    commitTime = '',
    ...message
  ] = info.split('\0');
  return {
    hash,
    message: message.join('\0').trimEnd(),
    author,
    authorEmail,
    authorTime: Number(authorTime),
    committer,
    committerEmail,
    commitTime: Number(commitTime),
    files,
  };
}

/**
 * Commits of `branch` whose change is already in the current branch under another hash
 * (cherry-picked or rebased), as `git cherry` reports them.
 */
export async function cherryPickedCommits(source: GitSource, branch: string, signal?: AbortSignal): Promise<string[]> {
  const output = await runGit(source, ['cherry', 'HEAD', branch], { signal });
  return output.split('\n').flatMap((line) => (line.startsWith('- ') ? [line.slice(2).trim()] : []));
}

export interface TreeEntry {
  name: string;
  /** Path relative to the repository root, with forward slashes. */
  path: string;
  directory: boolean;
}

/** The files and folders of a directory (`''`: the root) as of a commit, folders first. */
export async function listTree(source: GitSource, hash: string, directory: string): Promise<TreeEntry[]> {
  const output = await runGit(source, ['ls-tree', '-z', hash, ...(directory === '' ? [] : ['--', `${directory}/`])]);
  const entries: TreeEntry[] = [];
  for (const line of output.split('\0')) {
    // <mode> <type> <object>\t<path>
    const tab = line.indexOf('\t');
    if (tab < 0) {
      continue;
    }
    const entryPath = line.slice(tab + 1);
    entries.push({
      name: entryPath.slice(entryPath.lastIndexOf('/') + 1),
      path: entryPath,
      directory: line.slice(0, tab).split(' ')[1] === 'tree',
    });
  }
  return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}

/** Short names of the local and remote branches that contain the commit. */
export async function loadContainingBranches(source: GitSource, hash: string, signal?: AbortSignal): Promise<string[]> {
  const output = await runGit(source, ['branch', '--all', '--contains', hash, '--format=%(refname)'], { signal });
  return output.split('\n').flatMap((line) => {
    const ref = parseRefName(line.trim());
    return ref && !ref.name.endsWith('/HEAD') ? [ref.name] : [];
  });
}
