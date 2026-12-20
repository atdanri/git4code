import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { GitExecError, runGit, type GitSource } from '../git/exec';

/**
 * Whether the output of a failed `git revert` says that the revert would be empty: the changes of the commit are
 * undone already. Git reports this on stdout.
 */
function wasEmpty(error: GitExecError): boolean {
  return /nothing to commit/i.test(`${error.stdout}\n${error.stderr}`);
}

async function exists(source: GitSource, gitPath: string): Promise<boolean> {
  const file = (await runGit(source, ['rev-parse', '--git-path', gitPath])).trim();
  return fs.stat(path.resolve(source.root, file)).then(
    () => true,
    () => false,
  );
}

/**
 * Reverts the commits (newest first, as given). Commits whose revert would be empty, because their changes are
 * undone already, are skipped as in the original (GitRevertTest "empty revert"); git stops on them otherwise and
 * leaves a revert in progress that only the command line can end. A conflict leaves the revert in progress and fails.
 * Returns the number of skipped commits.
 */
export async function revertCommits(source: GitSource, hashes: readonly string[]): Promise<number> {
  let skipped = 0;
  let args = ['revert', '--no-edit', ...hashes];
  for (;;) {
    try {
      await runGit(source, args);
      return skipped;
    } catch (error) {
      const unmerged = (await runGit(source, ['diff', '--name-only', '--diff-filter=U']).catch(() => 'x')).trim();
      if (!(error instanceof GitExecError) || !wasEmpty(error) || unmerged !== '') {
        throw error;
      }
      skipped++;
      if (!(await exists(source, 'sequencer'))) {
        // The empty commit was the only one or the last one: nothing is left to do.
        return skipped;
      }
      // Goes on with the rest of the sequence.
      args = ['revert', '--skip'];
    }
  }
}
