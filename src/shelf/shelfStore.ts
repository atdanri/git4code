import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { nulSeparated, PATHSPEC_FROM_STDIN, runGit, type GitExecOptions, type GitSource } from '../git/exec';
import { parseNameStatus } from '../log/logLoader';
import type { CommitFile } from '../shared/logProtocol';
import { dropStash, resolveStashRef, unmergedPaths } from '../stash/stashOperations';

/**
 * The shelf: changes taken out of the working tree and kept as patch files outside of the repository.
 * A shelf is a patch `<id>.patch` with its description `<id>.json` in the shelf directory.
 */
export interface Shelf {
  id: string;
  name: string;
  /** Milliseconds since the epoch. */
  created: number;
  /** Root of the repository the changes come from. */
  root: string;
  files: CommitFile[];
  /** File system path of the patch. */
  patch: string;
  /** The commit the changes were made on; missing in shelves of older versions. */
  base?: string;
}

export class NothingToShelveError extends Error {}

/**
 * A patch git can apply, whatever the diff settings of the user are: no external diff tool, no textconv filter,
 * no colors and the standard a/ and b/ prefixes (diff.noprefix, diff.mnemonicPrefix).
 */
const PATCH_OPTIONS = [
  '--binary',
  '-M',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];

/** Writes the difference between two commits (or a commit and the working tree) as a patch file. */
export async function writePatch(source: GitSource, file: string, revisions: readonly string[]): Promise<void> {
  // git writes the file itself: no size limit and no re-encoding of the content.
  await runGit(source, ['diff', ...PATCH_OPTIONS, `--output=${file}`, ...revisions]);
}

/** Writes the changes of one commit as a patch file; works for the first commit of a repository as well. */
export async function writeCommitPatch(source: GitSource, file: string, hash: string): Promise<void> {
  // A merge commit gives its change against the first parent, as the log shows it.
  await runGit(source, ['show', '--format=', ...PATCH_OPTIONS, '--diff-merges=first-parent', `--output=${file}`, hash]);
}

/** Runs a task on a temporary index that holds `tree`; the index and working tree of the repository stay as they are. */
async function withTemporaryIndex<T>(
  source: GitSource,
  tree: string,
  task: (options: Pick<GitExecOptions, 'env'>, directory: string) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-index-'));
  const options = { env: { GIT_INDEX_FILE: path.join(directory, 'index') } };
  try {
    await runGit(source, ['read-tree', tree], options);
    return await task(options, directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/** Paths of a NUL-separated git output. */
function nulList(output: string): string[] {
  return output.split('\0').filter((entry) => entry !== '');
}

/** The staged paths, without renames: a rename is its deleted old path and its added new path. */
async function stagedPaths(source: GitSource): Promise<Set<string>> {
  return new Set(nulList(await runGit(source, ['diff', '--cached', '--name-only', '-z', '--no-renames', 'HEAD'])));
}

/**
 * The staging `git apply --3way` leaves behind, to be undone: the index entries of the patched paths that were
 * staged before, and the paths staged before at all.
 */
async function indexBeforeThreeWay(
  source: GitSource,
  file: string,
): Promise<{ staged: Set<string>; entries: string[] }> {
  const staged = await stagedPaths(source);
  // `--numstat -z`: `added<TAB>deleted<TAB>path` per file.
  const patched = nulList(await runGit(source, ['apply', '--numstat', '-z', file]))
    .map((line) => line.split('\t').slice(2).join('\t'))
    .filter((patchedPath) => staged.has(patchedPath));
  const entries =
    patched.length === 0 ? [] : nulList(await runGit(source, ['ls-files', '--stage', '-z', '--', ...patched]));
  // `<mode> <hash> <stage><TAB><path>`; only entries without conflicts.
  return { staged, entries: entries.filter((entry) => / 0\t/.test(entry)) };
}

/**
 * After `git apply --3way`: the patch only changes the working tree, as a plain `git apply` does. Paths the merge
 * newly staged are unstaged, patched paths that were staged before get their previous index entry back.
 * Paths with conflicts stay as they are, so that the conflicts can be resolved.
 */
async function restoreIndexAfterThreeWay(
  source: GitSource,
  before: { staged: Set<string>; entries: string[] },
): Promise<void> {
  const unmerged = new Set(nulList(await unmergedPaths(source)));
  const newlyStaged = [...(await stagedPaths(source))].filter((p) => !before.staged.has(p) && !unmerged.has(p));
  if (newlyStaged.length > 0) {
    await runGit(source, ['reset', '-q', ...PATHSPEC_FROM_STDIN], { input: nulSeparated(newlyStaged) });
  }
  const entries = before.entries.filter((entry) => !unmerged.has(entry.slice(entry.indexOf('\t') + 1)));
  if (entries.length > 0) {
    await runGit(source, ['update-index', '-z', '--index-info'], { input: `${nulSeparated(entries)}\0` });
  }
}

/** Applies a patch file to the working tree; falls back to a three-way merge if it does not apply cleanly. */
export async function applyPatch(source: GitSource, file: string): Promise<'applied' | 'conflicts'> {
  try {
    await runGit(source, ['apply', '--whitespace=nowarn', file]);
    return 'applied';
  } catch (error) {
    const conflictedBefore = await unmergedPaths(source);
    const indexBefore = await indexBeforeThreeWay(source, file).catch(() => undefined);
    let result: 'applied' | 'conflicts';
    try {
      await runGit(source, ['apply', '--whitespace=nowarn', '--3way', file]);
      result = 'applied';
    } catch {
      // The three-way merge applied the patch, but left conflicts to resolve.
      if ((await unmergedPaths(source)) === conflictedBefore) {
        // The plain attempt tells best why the patch does not apply.
        throw error;
      }
      result = 'conflicts';
    }
    // The patch is applied in any case; an index left staged is no reason to report a failure.
    if (indexBefore) {
      await restoreIndexAfterThreeWay(source, indexBefore).catch(() => undefined);
    }
    return result;
  }
}

/** Whether a text looks like a patch git can apply: a unified diff with at least one file header and hunk. */
export function looksLikePatch(text: string): boolean {
  return (
    /^(diff --git |--- )/m.test(text) &&
    /^@@ |^GIT binary patch|^(new|deleted) file mode |^rename (from|to) /m.test(text)
  );
}

/** Applies a patch given as text, e.g. from the clipboard. */
export async function applyPatchText(source: GitSource, text: string): Promise<'applied' | 'conflicts'> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-patch-'));
  try {
    const file = path.join(directory, 'clipboard.patch');
    // git needs a final newline, which a selection copied from an editor often lacks.
    await fs.writeFile(file, text.endsWith('\n') ? text : `${text}\n`);
    try {
      return await applyPatch(source, file);
    } catch (error) {
      // Copied from an editor with CRLF line endings, a patch of LF files does not apply as it is.
      if (!text.includes('\r\n')) {
        throw error;
      }
      const lf = text.replace(/\r\n/g, '\n');
      await fs.writeFile(file, lf.endsWith('\n') ? lf : `${lf}\n`);
      return await applyPatch(source, file);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/**
 * Files that differ from HEAD (staged or not), without untracked files and without submodules: git stash does not
 * take a changed submodule, and a patch cannot restore one.
 */
export async function localChanges(source: GitSource): Promise<CommitFile[]> {
  return parseNameStatus(
    await runGit(source, ['diff', '--name-status', '-z', '-M', '--ignore-submodules=all', 'HEAD']),
  );
}

/** The newest stash, or '' if there is none. */
async function stashTip(source: GitSource): Promise<string> {
  return (await runGit(source, ['rev-parse', '-q', '--verify', 'refs/stash']).catch(() => '')).trim();
}

/**
 * Shelve Changes: moves all changes of tracked files into a new shelf.
 * The changes go through a stash, so that they are never only in a half-written file.
 */
export async function shelveChanges(
  source: GitSource,
  directory: string,
  name: string,
  /** Only the changes of these files (paths relative to the root); all changes if omitted. */
  only?: readonly string[],
): Promise<Shelf> {
  const selected = only && new Set(only);
  const files = (await localChanges(source)).filter((file) => !selected || selected.has(file.path));
  if (files.length === 0) {
    throw new NothingToShelveError();
  }
  // The stash takes exactly these files, never a submodule. A rename consists of its old and its new path.
  // The stash runs with pathspec magic, so paths are marked literal.
  const pathspecs = files
    .flatMap((file) => [file.path, ...(file.originalPath ? [file.originalPath] : [])])
    .map((p) => `:(literal)${p}`);
  await fs.mkdir(directory, { recursive: true });
  const id = `${Date.now()}-${randomBytes(4).toString('hex')}`;
  const shelf: Shelf = {
    id,
    name,
    created: Date.now(),
    root: source.root,
    files,
    patch: path.join(directory, `${id}.patch`),
    base: (await runGit(source, ['rev-parse', 'HEAD'])).trim(),
  };

  // A path that is deleted in the index (git rm, the old name of a rename) is unknown to `git stash -- <path>`.
  // Back in the index it is a deletion in the working tree, which the stash takes.
  const removed = files.flatMap((file) =>
    file.status === 'deleted' ? [file.path] : file.originalPath ? [file.originalPath] : [],
  );
  if (removed.length > 0) {
    await runGit(source, ['reset', '-q', 'HEAD', ...PATHSPEC_FROM_STDIN], { input: nulSeparated(removed) });
  }
  const before = await stashTip(source);
  await runGit(source, ['stash', 'push', '-m', `Git4Code: Shelve ${name}`, ...PATHSPEC_FROM_STDIN], {
    pathspecMagic: true,
    input: nulSeparated(pathspecs),
  });
  // With nothing to save git succeeds without a stash; refs/stash is then still the stash of the user, if any.
  const hash = await stashTip(source);
  if (hash === '' || hash === before) {
    throw new NothingToShelveError();
  }
  const stash = { index: 0, hash, description: '', message: '', time: 0 };
  try {
    await writePatch(source, shelf.patch, [`${hash}^1`, hash]);
    const { size } = await fs.stat(shelf.patch);
    if (size === 0) {
      throw new Error('The patch of the shelf is empty.');
    }
    // The patch must apply to the commit it was made on, before the stash is dropped.
    await withTemporaryIndex(source, `${hash}^1`, (options) =>
      runGit(source, ['apply', '--cached', '--check', '--whitespace=nowarn', shelf.patch], options),
    );
    await fs.writeFile(path.join(directory, `${id}.json`), JSON.stringify(shelf, null, 2));
  } catch (error) {
    // Nothing is lost: the changes go back from the stash to the working tree.
    const ref = await resolveStashRef(source, stash);
    await runGit(source, ['stash', 'pop', '--index', ref], { pathspecMagic: true }).catch(() =>
      runGit(source, ['stash', 'pop', ref], { pathspecMagic: true }),
    );
    await fs.rm(shelf.patch, { force: true });
    throw error;
  }
  await dropStash(source, stash);
  return shelf;
}

/** git's own test: content with a NUL byte in its first 8000 bytes is binary. */
function isBinary(content: Buffer): boolean {
  return content.subarray(0, 8000).includes(0);
}

/**
 * The content a file has with the shelf applied to its base commit; empty for a file the shelf deletes,
 * undefined for binary content. The patch is applied to a temporary index, so neither the working tree nor the
 * index of the repository change.
 */
export async function shelvedFileContent(
  source: GitSource,
  shelf: Shelf,
  relativePath: string,
): Promise<string | undefined> {
  const { base } = shelf;
  if (!base) {
    throw new Error('The shelf does not record the commit it was made on.');
  }
  return withTemporaryIndex(source, base, async (options, directory) => {
    await runGit(source, ['apply', '--cached', '--whitespace=nowarn', shelf.patch], options);
    // Only a file that is not in the index has no content: one the shelf deletes.
    if ((await runGit(source, ['ls-files', '--cached', '-z', '--', relativePath], options)) === '') {
      return '';
    }
    // git writes the file itself: no size limit and no decoding of binary content.
    // git creates the directories of the prefix only along forward slashes.
    const prefix = `${path.join(directory, 'files').replaceAll('\\', '/')}/`;
    await runGit(source, ['checkout-index', `--prefix=${prefix}`, '--', relativePath], options);
    const content = await fs.readFile(path.join(prefix, relativePath));
    return isBinary(content) ? undefined : content.toString('utf8');
  });
}

/** All shelves in the directory, newest first. */
export async function listShelves(directory: string): Promise<Shelf[]> {
  const names = await fs.readdir(directory).catch(() => [] as string[]);
  const shelves: Shelf[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) {
      continue;
    }
    try {
      const shelf = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')) as Shelf;
      // The directory may have moved (settings sync, another machine).
      shelves.push({ ...shelf, patch: path.join(directory, `${shelf.id}.patch`) });
    } catch {
      // A broken description hides only that shelf.
    }
  }
  return shelves.sort((a, b) => b.created - a.created);
}

export async function deleteShelf(directory: string, shelf: Shelf): Promise<void> {
  await fs.rm(shelf.patch, { force: true });
  await fs.rm(path.join(directory, `${shelf.id}.json`), { force: true });
}

/**
 * Unshelve: applies the shelf to the working tree and removes it. A shelf that applied with conflicts is kept,
 * so that its changes stay available as they were while the conflicts are resolved.
 */
export async function unshelve(source: GitSource, directory: string, shelf: Shelf): Promise<'applied' | 'conflicts'> {
  const result = await applyPatch(source, shelf.patch);
  if (result === 'applied') {
    await deleteShelf(directory, shelf);
  }
  return result;
}
