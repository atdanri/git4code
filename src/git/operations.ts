/**
 * Git commands on a repository that several features share: ranges of commits, merge, reset, operations in progress.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { runGit, type GitSource } from './exec';

export interface CommitSummary {
  hash: string;
  subject: string;
  author: string;
  /** Author time in seconds since the epoch. */
  time: number;
}

/** Commits of a revision range (`a..b`, or revisions with `--not`), newest first. */
export async function commitsInRange(
  source: GitSource,
  range: readonly string[],
  limit: number,
): Promise<CommitSummary[]> {
  const output = await runGit(source, ['log', '--format=%H%x00%s%x00%an%x00%at%x00', `--max-count=${limit}`, ...range]);
  const fields = output.split('\0');
  const commits: CommitSummary[] = [];
  for (let i = 0; i + 4 <= fields.length; i += 4) {
    commits.push({
      hash: (fields[i] ?? '').trim(),
      subject: fields[i + 1] ?? '',
      author: fields[i + 2] ?? '',
      time: Number(fields[i + 3]),
    });
  }
  return commits;
}

/**
 * Commits of HEAD that the push target does not have: not in `upstream`, or without one not on any branch of `remote`.
 */
export async function outgoingCommits(
  source: GitSource,
  target: { upstream: string } | { remote: string },
  limit: number,
): Promise<CommitSummary[]> {
  const range = 'upstream' in target ? [`${target.upstream}..HEAD`] : ['HEAD', '--not', `--remotes=${target.remote}`];
  return commitsInRange(source, range, limit);
}

/**
 * Whether a branch name matches one of the protected branch patterns. As in GitSharedSettings, a pattern is a
 * regular expression that has to match the whole name; an invalid pattern matches nothing.
 */
export function isProtectedBranch(branch: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    try {
      return new RegExp(`^(?:${pattern})$`).test(branch);
    } catch {
      return false;
    }
  });
}

export function isShallow(source: GitSource): Promise<boolean> {
  return runGit(source, ['rev-parse', '--is-shallow-repository']).then(
    (output) => output.trim() === 'true',
    () => false,
  );
}

export type ResetMode = 'soft' | 'mixed' | 'hard' | 'keep';

export async function resetHead(source: GitSource, mode: ResetMode, commit: string): Promise<void> {
  if (commit.startsWith('-')) {
    throw new Error(`Not a commit: ${commit}`);
  }
  await runGit(source, ['reset', `--${mode}`, commit]);
}

export async function mergeRef(source: GitSource, ref: string, options: readonly string[]): Promise<void> {
  await runGit(source, ['merge', ...options, ref]);
}

/** Operations that can stop halfway (on a conflict) and are then continued or aborted. */
export type OperationKind = 'merge' | 'rebase' | 'cherryPick' | 'revert';

/** The pseudo ref git keeps while the operation is in progress. A rebase is told by the Git extension instead. */
const OPERATION_HEAD: Record<Exclude<OperationKind, 'rebase'>, string> = {
  merge: 'MERGE_HEAD',
  cherryPick: 'CHERRY_PICK_HEAD',
  revert: 'REVERT_HEAD',
};

/** Whether a merge, cherry-pick or revert is in progress. */
export function isInProgress(source: GitSource, kind: Exclude<OperationKind, 'rebase'>): Promise<boolean> {
  return runGit(source, ['rev-parse', '--verify', '--quiet', OPERATION_HEAD[kind]]).then(
    () => true,
    () => false,
  );
}

/** Whether a rebase is in progress: git keeps its state in rebase-merge or rebase-apply. */
export async function isRebaseInProgress(source: GitSource): Promise<boolean> {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const gitPath = (await runGit(source, ['rev-parse', '--git-path', name])).trim();
    if (
      await fs.stat(path.resolve(source.root, gitPath)).then(
        () => true,
        () => false,
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Whether the index has unmerged paths (unresolved conflicts). */
export async function hasUnmergedFiles(source: GitSource): Promise<boolean> {
  return (await runGit(source, ['ls-files', '--unmerged'])).trim() !== '';
}
