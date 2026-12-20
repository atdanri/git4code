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

export interface OperationState {
  kind: OperationKind;
  /** During a rebase: the branch being rebased (rebase-merge/head-name). */
  branch?: string;
}

/**
 * The operation in progress, as the branch widget of the original names it (GitOperationState): one git call for
 * the paths of all state files, then a look at which of them exist.
 */
export async function operationInProgress(source: GitSource): Promise<OperationState | undefined> {
  const names = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'] as const;
  const paths = (await runGit(source, ['rev-parse', ...names.flatMap((name) => ['--git-path', name])]))
    .split('\n')
    .map((line) => path.resolve(source.root, line.trim()));
  const exists = await Promise.all(
    paths.map((file) =>
      fs.stat(file).then(
        () => true,
        () => false,
      ),
    ),
  );
  const rebaseDir = exists[0] ? paths[0] : exists[1] ? paths[1] : undefined;
  if (rebaseDir !== undefined) {
    const headName = await fs.readFile(path.join(rebaseDir, 'head-name'), 'utf8').catch(() => '');
    const branch = headName.trim().replace(/^refs\/heads\//, '');
    return { kind: 'rebase', ...(branch !== '' && branch !== 'detached HEAD' ? { branch } : {}) };
  }
  const kinds: OperationKind[] = ['merge', 'cherryPick', 'revert'];
  const index = [exists[2], exists[3], exists[4]].findIndex(Boolean);
  const kind = kinds[index];
  return kind === undefined ? undefined : { kind };
}

/** Whether the index has unmerged paths (unresolved conflicts). */
export async function hasUnmergedFiles(source: GitSource): Promise<boolean> {
  return (await runGit(source, ['ls-files', '--unmerged'])).trim() !== '';
}
