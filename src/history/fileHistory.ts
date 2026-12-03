import { runGit, type GitSource } from '../git/exec';

/**
 * The history of a file across renames, a port of git4idea's GitFileHistory. `git log --follow` drops merge commits,
 * so the history is put together from pieces instead:
 * 1. `git log <start> -- <path>` back to the commit that added the path,
 * 2. `git show -M --follow --name-status <that commit> -- <path>` tells whether it added the file or renamed it,
 * 3. after a rename the history goes on from the parent of that commit with the old path, and so on.
 * Like the original the logs use --full-history --simplify-merges, which keeps merges that matter for the file.
 */

export interface FileHistoryRequest {
  /** Where the history starts: revisions, or options like `--branches`. */
  starts: readonly string[];
  /** Path relative to the repository root, with forward slashes. */
  path: string;
  /** Options that select and order the commits (filters, `--date-order`); also passed to `git rev-list --count`. */
  filters?: readonly string[];
  /** Options of `git log` that only shape the output, e.g. `--format`. */
  output: readonly string[];
}

export interface FileHistoryEntry<T> {
  item: T;
  /** Path of the file in this commit, relative to the repository root. */
  path: string;
}

export interface FileHistoryPage<T> {
  entries: FileHistoryEntry<T>[];
  /** Whether there are entries after these. */
  more: boolean;
}

/** One piece of the history: the commits of `revisions` that changed `path`. */
interface Segment {
  revisions: string[];
  path: string;
}

const HISTORY_OPTIONS = ['--full-history', '--simplify-merges'];

/** The newest commit that added the path, with its parents; undefined if there is none (e.g. a shallow clone). */
async function addingCommit(
  source: GitSource,
  starts: readonly string[],
  path: string,
  signal?: AbortSignal,
): Promise<{ hash: string; parents: string[] } | undefined> {
  const output = await runGit(
    source,
    ['log', '-n1', '--format=%H %P', '--diff-filter=A', ...HISTORY_OPTIONS, ...starts, '--', path],
    { signal },
  );
  const [hash, ...parents] = output.trim().split(' ').filter(Boolean);
  return hash === undefined ? undefined : { hash, parents };
}

/** The path the file had in the parent of the commit, if the commit renamed it (getParentsAndPathsIfRename). */
export async function renamedFrom(
  source: GitSource,
  hash: string,
  path: string,
  signal?: AbortSignal,
): Promise<{ parent: string; path: string } | undefined> {
  const output = await runGit(
    source,
    ['show', '-M', '--follow', '--name-status', '-z', '--format=%P', hash, '--', path],
    { signal },
  );
  // `<parents>\0\nR100\0<old>\0<new>\0`
  const [parents = '', status = '', oldPath] = output.split('\0');
  const parent = parents.trim().split(' ')[0];
  return parent && status.trim().startsWith('R') && oldPath ? { parent, path: oldPath } : undefined;
}

/** The pieces of the history, newest first. Each one is only looked for once the ones before it are used up. */
async function* segments(
  source: GitSource,
  request: FileHistoryRequest,
  signal?: AbortSignal,
): AsyncGenerator<Segment> {
  const queue = [{ starts: [...request.starts], path: request.path }];
  const visited = new Set<string>();
  for (let start = queue.shift(); start; start = queue.shift()) {
    const key = `${start.starts.join(' ')}\0${start.path}`;
    if (visited.has(key)) {
      continue;
    }
    visited.add(key);
    const added = await addingCommit(source, start.starts, start.path, signal);
    // Older commits that changed a file with the same path belong to another file (deleted, then added again).
    const before = added?.parents.map((parent) => `^${parent}`) ?? [];
    yield { revisions: [...start.starts, ...before], path: start.path };
    const rename = added && (await renamedFrom(source, added.hash, start.path, signal));
    if (rename) {
      queue.push({ starts: [rename.parent], path: rename.path });
    }
  }
}

/**
 * One page of the history of a file: `limit` entries from position `skip` on. Pieces before that position are only
 * counted (`git rev-list --count`), so a page never loads more than it shows.
 */
export async function loadFileHistory<T>(
  source: GitSource,
  request: FileHistoryRequest,
  parse: (output: string) => T[],
  skip: number,
  limit: number,
  signal?: AbortSignal,
): Promise<FileHistoryPage<T>> {
  const entries: FileHistoryEntry<T>[] = [];
  const filters = request.filters ?? [];
  let position = skip;
  // One entry more than asked for tells whether there is another page.
  for await (const segment of segments(source, request, signal)) {
    const selection = [...HISTORY_OPTIONS, ...filters, ...segment.revisions, '--', segment.path];
    if (position > 0) {
      const count = Number((await runGit(source, ['rev-list', '--count', ...selection], { signal })).trim());
      if (position >= count) {
        position -= count;
        continue;
      }
    }
    const wanted = limit + 1 - entries.length;
    const output = await runGit(
      source,
      ['log', ...request.output, `--skip=${position}`, `--max-count=${wanted}`, ...selection],
      { signal },
    );
    position = 0;
    entries.push(...parse(output).map((item) => ({ item, path: segment.path })));
    if (entries.length > limit) {
      break;
    }
  }
  return { entries: entries.slice(0, limit), more: entries.length > limit };
}
