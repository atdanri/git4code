import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { runGit, type GitSource } from '../git/exec';
import { isProtectedBranch } from '../git/operations';

/**
 * Editing of commits of the current branch (Git.Reword.Commit, Git.Drop.Commits, Git.Interactive.Rebase):
 * an interactive rebase whose todo list is written here instead of in an editor.
 */

export type RebaseAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';

export interface RebaseEntry {
  hash: string;
  subject: string;
  action: RebaseAction;
  /** The new commit message for the action `reword`. */
  message?: string;
}

export class CommitEditingError extends Error {}

/** `cp '<file>'`: used as an editor, git appends the file to edit, so the file is replaced by ours. */
export function copyCommand(file: string): string {
  return `cp ${shellQuote(file)}`;
}

/** A file path as one word for the shell git runs editors and `exec` lines with. */
export function shellQuote(file: string): string {
  return `'${file.split(path.sep).join('/').replaceAll("'", "'\\''")}'`;
}

export interface RebaseRange {
  /** Argument of `git rebase` that names what the commits are rebased onto. */
  base: string[];
  /** The commits from the given one up to HEAD, oldest first. */
  commits: RebaseEntry[];
}

/**
 * The commits an edit of `hash` has to rewrite. Fails if the commit is not part of the current branch
 * or if there is a merge commit on the way to HEAD (a plain rebase would flatten it).
 */
export async function rebaseRange(source: GitSource, hash: string): Promise<RebaseRange> {
  try {
    await runGit(source, ['merge-base', '--is-ancestor', hash, 'HEAD']);
  } catch {
    throw new CommitEditingError('The commit is not in the current branch.');
  }
  const parents = (await runGit(source, ['rev-list', '--parents', '-n', '1', hash])).trim().split(' ').slice(1);
  const isRoot = parents.length === 0;
  const output = await runGit(source, [
    'log',
    '--reverse',
    '--format=%H%x00%P%x00%s%x00',
    isRoot ? 'HEAD' : `${hash}^..HEAD`,
  ]);
  const fields = output.split('\0');
  const commits: RebaseEntry[] = [];
  for (let i = 0; i + 3 <= fields.length; i += 3) {
    if ((fields[i + 1] ?? '').includes(' ')) {
      throw new CommitEditingError('There is a merge commit between the commit and HEAD.');
    }
    commits.push({ hash: (fields[i] ?? '').trim(), subject: fields[i + 2] ?? '', action: 'pick' });
  }
  return { base: isRoot ? ['--root'] : [`${hash}^`], commits };
}

/** Whether a remote branch contains the commit, i.e. editing it rewrites published history. */
export async function isPushed(source: GitSource, hash: string): Promise<boolean> {
  return (await runGit(source, ['branch', '--remotes', '--contains', hash])).trim() !== '';
}

/**
 * A protected remote branch that contains the commit, e.g. `origin/main` (findProtectedRemoteBranch); undefined if
 * there is none. The patterns name branches without their remote, as in the original.
 */
export async function protectedBranchContaining(
  source: GitSource,
  hash: string,
  patterns: readonly string[],
): Promise<string | undefined> {
  if (patterns.length === 0) {
    return undefined;
  }
  const output = await runGit(source, ['branch', '--remotes', '--contains', hash, '--format=%(refname:lstrip=2)']);
  return output
    .split('\n')
    .map((name) => name.trim())
    .find((name) => {
      const branch = name.slice(name.indexOf('/') + 1);
      return name.includes('/') && branch !== 'HEAD' && isProtectedBranch(branch, patterns);
    });
}

/**
 * Runs the rebase with the given todo list. `reword` names the commit that gets the new `message`.
 * Local changes are stashed and restored by git (--autostash). After a conflict the rebase stays
 * in progress, to be continued or aborted by the user.
 */
export async function runRebase(
  source: GitSource,
  range: RebaseRange,
  reword?: { hash: string; message: string },
): Promise<void> {
  const first = range.commits.find((entry) => entry.action !== 'drop');
  if (!first) {
    throw new CommitEditingError('All commits would be dropped.');
  }
  if (first.action !== 'pick' && first.action !== 'reword') {
    throw new CommitEditingError('The first commit cannot be squashed: there is no commit before it.');
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-rebase-'));
  try {
    const todo = path.join(directory, 'todo');
    const lines: string[] = [];
    for (const [index, entry] of range.commits.entries()) {
      if (entry.hash === reword?.hash) {
        lines.push(`reword ${entry.hash}`);
      } else if (entry.action === 'reword') {
        // The message editor also runs for squashed commits, so it cannot hand out several messages in order.
        // Instead the commit is picked and amended with its message right away.
        const message = path.join(directory, `message-${index}`);
        await fs.writeFile(message, (entry.message ?? entry.subject).trimEnd() + '\n');
        lines.push(`pick ${entry.hash}`, `exec git commit --amend --only --no-verify -q -F ${shellQuote(message)}`);
      } else {
        lines.push(`${entry.action} ${entry.hash}`);
      }
    }
    await fs.writeFile(todo, lines.join('\n') + '\n');
    // Squashed commits keep the combined message git proposes.
    let editor = 'true';
    if (reword) {
      const message = path.join(directory, 'message');
      await fs.writeFile(message, reword.message.trimEnd() + '\n');
      editor = copyCommand(message);
    }
    // A message that goes through the editor would lose its lines starting with '#'; they are text here,
    // as for the last commit. Without a reword the editor only accepts what git proposes, comments included.
    const cleanup = reword ? ['-c', 'commit.cleanup=whitespace'] : [];
    await runGit(source, [...cleanup, 'rebase', '--interactive', '--autostash', ...range.base], {
      editor: { message: editor, sequence: copyCommand(todo) },
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/**
 * Edit Commit Message: replaces the message of a commit of the current branch. Like the original (GitRewordOperation)
 * the hooks do not run: the changes of the commit stay as they are.
 */
export async function rewordCommit(source: GitSource, hash: string, message: string): Promise<void> {
  const head = (await runGit(source, ['rev-parse', 'HEAD'])).trim();
  if (head === hash) {
    // The last commit needs no rebase. --only without paths leaves staged changes out of the commit.
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-reword-'));
    try {
      const file = path.join(directory, 'message');
      await fs.writeFile(file, message);
      await runGit(source, ['commit', '--amend', '-F', file, '--only', '--no-verify']);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
    return;
  }
  await runRebase(source, await rebaseRange(source, hash), { hash, message });
}

/** Drop Commit: removes a commit from the current branch. */
export async function dropCommit(source: GitSource, hash: string): Promise<void> {
  const range = await rebaseRange(source, hash);
  const [target, ...rest] = range.commits;
  if (!target) {
    return;
  }
  if (rest.length === 0 && range.base[0] !== '--root') {
    // Dropping the last commit is a reset; the rebase todo would be empty.
    await runGit(source, ['reset', '--keep', `${hash}^`]);
    return;
  }
  await runRebase(source, { ...range, commits: [{ ...target, action: 'drop' }, ...rest] });
}

/**
 * The range that contains all the given commits, with the oldest of them first.
 * Fails if they are not on one line of history of the current branch.
 */
async function rangeOf(source: GitSource, hashes: readonly string[]): Promise<RebaseRange> {
  let last: unknown = new CommitEditingError('No commits selected.');
  for (const candidate of hashes) {
    try {
      const range = await rebaseRange(source, candidate);
      const inRange = new Set(range.commits.map((entry) => entry.hash));
      if (hashes.every((hash) => inRange.has(hash))) {
        return range;
      }
    } catch (error) {
      last = error;
    }
  }
  throw last instanceof CommitEditingError
    ? last
    : new CommitEditingError('The selected commits are not on one line of history.');
}

/** The oldest of the commits, i.e. the one whose history rewrite covers all of them. */
export async function oldestCommit(source: GitSource, hashes: readonly string[]): Promise<string | undefined> {
  return (await rangeOf(source, hashes)).commits[0]?.hash;
}

/** Drop Commits: removes several commits from the current branch. */
export async function dropCommits(source: GitSource, hashes: readonly string[]): Promise<void> {
  if (hashes.length === 1 && hashes[0] !== undefined) {
    await dropCommit(source, hashes[0]);
    return;
  }
  const range = await rangeOf(source, hashes);
  const dropped = new Set(hashes);
  const oldest = range.commits[0];
  if (oldest && range.base[0] !== '--root' && range.commits.every((entry) => dropped.has(entry.hash))) {
    // Dropping the last commits of the branch is a reset; the rebase todo would be empty.
    await runGit(source, ['reset', '--keep', `${oldest.hash}^`]);
    return;
  }
  await runRebase(source, {
    ...range,
    commits: range.commits.map((entry) => (dropped.has(entry.hash) ? { ...entry, action: 'drop' } : entry)),
  });
}

/**
 * Squash Commits: folds the commits into the oldest of them. Commits in between that are not
 * selected move behind the squashed commit.
 */
export async function squashCommits(source: GitSource, hashes: readonly string[]): Promise<void> {
  const range = await rangeOf(source, hashes);
  const selected = new Set(hashes);
  const [oldest, ...rest] = range.commits;
  if (!oldest || selected.size < 2) {
    throw new CommitEditingError('Select at least two commits to squash.');
  }
  await runRebase(source, {
    ...range,
    commits: [
      oldest,
      ...rest.filter((entry) => selected.has(entry.hash)).map((entry): RebaseEntry => ({ ...entry, action: 'squash' })),
      ...rest.filter((entry) => !selected.has(entry.hash)),
    ],
  });
}
