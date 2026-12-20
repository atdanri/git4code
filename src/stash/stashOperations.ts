/** Git commands on stashes. */
import { GitExecError, runGit, type GitSource } from '../git/exec';
import { parseNameStatus } from '../log/logLoader';
import type { CommitFile } from '../shared/logProtocol';
import { StashStrings } from '../strings';

export interface StashEntry {
  index: number;
  /** Commit of the stash. */
  hash: string;
  /** `On main: message` or `WIP on main: 1234567 subject`. */
  description: string;
  /** The part after `On <branch>:`, as the original shows it (GitStashUtils.loadStashStack). */
  message: string;
  /** The branch the stash was created on, if the description names one. */
  branch?: string;
  /** Author time in seconds since the epoch. */
  time: number;
}

/** Splits `On main: message` / `WIP on main: 1234567 subject` into branch and message. */
export function parseStashDescription(description: string): { branch?: string; message: string } {
  const colon = description.indexOf(':');
  if (colon < 0) {
    return { message: description.trim() };
  }
  const branch = description
    .slice(0, colon)
    .replace(/^(WIP on|On)\s+/, '')
    .trim();
  return { branch: branch === '' ? undefined : branch, message: description.slice(colon + 1).trim() };
}

export async function listStashes(source: GitSource): Promise<StashEntry[]> {
  const output = await runGit(source, ['stash', 'list', '--format=%H %at %gs']);
  return output
    .split('\n')
    .filter((line) => line !== '')
    .map((line, index) => {
      const [hash = '', time = '0'] = line.split(' ', 2);
      const description = line.slice(hash.length + time.length + 2);
      return { index, hash, description, time: Number(time), ...parseStashDescription(description) };
    });
}

/** The stash of a list is gone: dropped or popped since the list was read. */
export class StashNotFoundError extends Error {
  constructor() {
    super(StashStrings.notFound);
  }
}

/** `stash pop|apply --index` failed because the staged changes do not apply; nothing changed, the stash is kept. */
export class StashIndexConflictError extends Error {
  constructor(readonly details: string) {
    super(StashStrings.indexConflict);
  }
}

/**
 * The reflog selector (`stash@{n}`) of a stash from a list. Every new or dropped stash shifts the numbers, so the list
 * may be outdated: the selector is checked against the hash right before a command, and else looked up by the hash.
 */
export async function resolveStashRef(source: GitSource, entry: StashEntry): Promise<string> {
  const ref = `stash@{${entry.index}}`;
  const hash = await runGit(source, ['rev-parse', '-q', '--verify', ref]).catch(() => '');
  if (hash.trim() === entry.hash) {
    return ref;
  }
  const current = (await listStashes(source)).find((candidate) => candidate.hash === entry.hash);
  if (!current) {
    throw new StashNotFoundError();
  }
  return `stash@{${current.index}}`;
}

/** Paths with merge conflicts, as git lists them. */
export async function unmergedPaths(source: GitSource): Promise<string> {
  return runGit(source, ['diff', '--name-only', '-z', '--diff-filter=U']).catch(() => '');
}

/**
 * Pop or Apply (GitStashUtils.unstash): `git stash pop|apply [--index] stash@{n}`. Returns 'conflicts' if the stash
 * was merged with conflicts; git keeps a popped stash then, until the conflicts are resolved and it is dropped.
 */
export async function applyStash(
  source: GitSource,
  entry: StashEntry,
  options: { pop: boolean; reinstateIndex: boolean },
): Promise<'applied' | 'conflicts'> {
  const ref = await resolveStashRef(source, entry);
  const conflictsBefore = await unmergedPaths(source);
  const args = ['stash', options.pop ? 'pop' : 'apply', ...(options.reinstateIndex ? ['--index'] : []), ref];
  try {
    await runGit(source, args, { pathspecMagic: true });
    return 'applied';
  } catch (error) {
    // GitSimpleEventDetector INDEX_CONFLICT_ON_UNSTASH: only to be resolved by hand.
    if (error instanceof GitExecError && /conflicts in index/i.test(error.stderr)) {
      throw new StashIndexConflictError(error.message);
    }
    if ((await unmergedPaths(source)) !== conflictsBefore) {
      return 'conflicts';
    }
    throw error;
  }
}

/** Drop: removes a stash from a list (see `resolveStashRef`). */
export async function dropStash(source: GitSource, entry: StashEntry): Promise<void> {
  await runGit(source, ['stash', 'drop', await resolveStashRef(source, entry)], { pathspecMagic: true });
}

/** Git.Stash with its options (`--keep-index`, `--include-untracked`); an empty message lets git name the stash. */
export async function createStash(source: GitSource, message: string, flags: readonly string[]): Promise<boolean> {
  const args = ['stash', 'push', ...flags, ...(message.trim() === '' ? [] : ['-m', message.trim()])];
  // Without pathspec magic, --include-untracked would leave the untracked files in place.
  const output = await runGit(source, args, { pathspecMagic: true });
  // With nothing to stash git succeeds without creating a stash; the result tells whether one was created.
  return !output.includes('No local changes to save');
}

/** A file of a stash; untracked files are in a third parent of the stash commit (`--include-untracked`). */
export type StashFile = CommitFile & { untracked?: boolean };

/** Files a stash changed against the commit it was created on, and the untracked files it holds. */
export async function stashFiles(source: GitSource, hash: string): Promise<StashFile[]> {
  const [changes, untracked] = await Promise.all([
    runGit(source, ['diff', '--name-status', '-z', '-M', `${hash}^1`, hash]),
    runGit(source, ['ls-tree', '-r', '-z', '--name-only', `${hash}^3`]).catch(() => ''),
  ]);
  return [
    ...parseNameStatus(changes),
    ...untracked
      .split('\0')
      .filter((file) => file !== '')
      .map((file): StashFile => ({ path: file, status: 'added', untracked: true })),
  ];
}

/**
 * `git stash branch`: creates a branch at the commit the stash was made on, checks it out and pops the stash there.
 * The stash is `stash@{n}`, or an entry of a list, which is checked first (see `resolveStashRef`).
 */
export async function stashBranch(source: GitSource, stash: number | StashEntry, branch: string): Promise<void> {
  const ref = typeof stash === 'number' ? `stash@{${stash}}` : await resolveStashRef(source, stash);
  await runGit(source, ['stash', 'branch', branch, ref], { pathspecMagic: true });
}

export async function clearStashes(source: GitSource): Promise<void> {
  await runGit(source, ['stash', 'clear']);
}
