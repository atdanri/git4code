/** Git commands on stashes. */
import { runGit, type GitSource } from '../git/exec';
import { parseNameStatus } from '../log/logLoader';
import type { CommitFile } from '../shared/logProtocol';

export interface StashEntry {
  index: number;
  /** Commit of the stash. */
  hash: string;
  /** `On main: message` or `WIP on main: 1234567 subject`. */
  description: string;
}

export async function listStashes(source: GitSource): Promise<StashEntry[]> {
  const output = await runGit(source, ['stash', 'list', '--format=%H %gs']);
  return output
    .split('\n')
    .filter((line) => line !== '')
    .map((line, index) => {
      const space = line.indexOf(' ');
      return { index, hash: line.slice(0, space), description: line.slice(space + 1) };
    });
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

/** `git stash branch`: creates a branch at the commit the stash was made on, checks it out and pops the stash there. */
export async function stashBranch(source: GitSource, index: number, branch: string): Promise<void> {
  await runGit(source, ['stash', 'branch', branch, `stash@{${index}}`]);
}

export async function clearStashes(source: GitSource): Promise<void> {
  await runGit(source, ['stash', 'clear']);
}
