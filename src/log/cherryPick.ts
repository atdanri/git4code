import { GitExecError, runGit, type GitSource } from '../git/exec';

export interface CherryPickOptions {
  /** Applies merge commits relative to their first parent (`-m 1`). */
  mainline?: boolean;
  /** Adds "(cherry picked from commit …)" to the messages (`-x`), for commits published on a protected branch. */
  recordOrigin?: boolean;
}

/** Whether a cherry-pick in progress stopped because its commit would be empty, not because of a conflict. */
async function stoppedOnEmptyCommit(source: GitSource): Promise<boolean> {
  const exists = (args: string[]): Promise<boolean> =>
    runGit(source, args).then(
      () => true,
      () => false,
    );
  if (!(await exists(['rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD']))) {
    return false;
  }
  const unmerged = await runGit(source, ['diff', '--name-only', '--diff-filter=U']);
  // `diff --cached --quiet` fails if something is staged.
  return unmerged.trim() === '' && (await exists(['diff', '--cached', '--quiet']));
}

/**
 * Cherry-picks the commits (oldest first) onto HEAD. Commits whose changes HEAD already has are skipped, as in the
 * original (CherryPickProcess); git stops on them otherwise. A conflict leaves the cherry-pick in progress, with the
 * remaining commits still to do, and fails. Returns the skipped commits.
 */
export async function cherryPickCommits(
  source: GitSource,
  hashes: readonly string[],
  options: CherryPickOptions = {},
): Promise<string[]> {
  const skipped: string[] = [];
  let args = [
    'cherry-pick',
    ...(options.recordOrigin ? ['-x'] : []),
    ...(options.mainline ? ['-m', '1'] : []),
    ...hashes,
  ];
  for (;;) {
    try {
      await runGit(source, args);
      return skipped;
    } catch (error) {
      if (!(error instanceof GitExecError) || !(await stoppedOnEmptyCommit(source))) {
        throw error;
      }
      skipped.push((await runGit(source, ['rev-parse', 'CHERRY_PICK_HEAD'])).trim());
      // Goes on with the rest of the sequence.
      args = ['cherry-pick', '--skip'];
    }
  }
}
