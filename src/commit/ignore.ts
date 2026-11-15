import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execGit } from '../git/exec';

/** Where an ignore rule goes: the shared `.gitignore` of the repository root, or the local `.git/info/exclude`. */
export type IgnoreTarget = 'gitignore' | 'exclude';

/** The pattern that ignores exactly this path (relative to the repository root, forward slashes). */
export function ignorePattern(relativePath: string): string {
  // Anchored at the root; characters with a meaning in patterns are taken literally.
  return `/${relativePath.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')}`;
}

export async function ignoreFile(gitPath: string, root: string, target: IgnoreTarget): Promise<string> {
  if (target === 'gitignore') {
    return path.join(root, '.gitignore');
  }
  const exclude = await execGit(gitPath, ['rev-parse', '--git-path', 'info/exclude'], { cwd: root });
  return path.resolve(root, exclude.trim());
}

/** Git.Ignore.File: appends ignore rules for the paths; rules that are already there are not repeated. */
export async function ignorePaths(
  gitPath: string,
  root: string,
  target: IgnoreTarget,
  relativePaths: readonly string[],
): Promise<string> {
  const file = await ignoreFile(gitPath, root, target);
  const existing = await fs.readFile(file, 'utf8').catch(() => '');
  const present = new Set(existing.split(/\r?\n/));
  const added = relativePaths.map(ignorePattern).filter((pattern) => !present.has(pattern));
  if (added.length > 0) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const separator = existing === '' || existing.endsWith('\n') ? '' : '\n';
    await fs.writeFile(file, `${existing}${separator}${added.join('\n')}\n`);
  }
  return file;
}

/** VcsConfiguration.saveCommitMessage: the message moves to the front of the recent messages. */
export function addRecentMessage(recent: readonly string[], message: string, limit = 25): string[] {
  const trimmed = message.trim();
  return trimmed === '' ? [...recent] : [trimmed, ...recent.filter((other) => other !== trimmed)].slice(0, limit);
}
