import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { runGit, type GitSource } from '../git/exec';
import { parseNameStatus } from '../log/logLoader';
import type { CommitFile } from '../shared/logProtocol';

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

/** Writes the difference between two commits (or a commit and the working tree) as a patch file. */
export async function writePatch(source: GitSource, file: string, revisions: readonly string[]): Promise<void> {
  // git writes the file itself: no size limit and no re-encoding of the content.
  await runGit(source, ['diff', '--binary', '-M', `--output=${file}`, ...revisions]);
}

/** Writes the changes of one commit as a patch file; works for the first commit of a repository as well. */
export async function writeCommitPatch(source: GitSource, file: string, hash: string): Promise<void> {
  // A merge commit gives its change against the first parent, as the log shows it.
  await runGit(source, ['show', '--format=', '--binary', '-M', '--diff-merges=first-parent', `--output=${file}`, hash]);
}

/** Applies a patch file to the working tree; falls back to a three-way merge if it does not apply cleanly. */
export async function applyPatch(source: GitSource, file: string): Promise<'applied' | 'conflicts'> {
  try {
    await runGit(source, ['apply', '--whitespace=nowarn', file]);
    return 'applied';
  } catch (error) {
    const conflicted = (): Promise<string> =>
      runGit(source, ['diff', '--name-only', '--diff-filter=U']).catch(() => '');
    const conflictedBefore = await conflicted();
    try {
      await runGit(source, ['apply', '--whitespace=nowarn', '--3way', file]);
      return 'applied';
    } catch {
      // The three-way merge applied the patch, but left conflicts to resolve.
      if ((await conflicted()) !== conflictedBefore) {
        return 'conflicts';
      }
      // The plain attempt tells best why the patch does not apply.
      throw error;
    }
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

/** Files that differ from HEAD (staged or not), without untracked files. */
export async function localChanges(source: GitSource): Promise<CommitFile[]> {
  return parseNameStatus(await runGit(source, ['diff', '--name-status', '-z', '-M', 'HEAD']));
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
  // A rename consists of its old and its new path. The stash runs with pathspec magic, so paths are marked literal.
  const pathspecs = selected
    ? [
        '--',
        ...files
          .flatMap((file) => [file.path, ...(file.originalPath ? [file.originalPath] : [])])
          .map((p) => `:(literal)${p}`),
      ]
    : [];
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

  if (selected) {
    // A path that is deleted in the index (git rm, the old name of a rename) is unknown to `git stash -- <path>`.
    // Back in the index it is a deletion in the working tree, which the stash takes.
    const removed = files.flatMap((file) =>
      file.status === 'deleted' ? [file.path] : file.originalPath ? [file.originalPath] : [],
    );
    if (removed.length > 0) {
      await runGit(source, ['reset', '-q', 'HEAD', '--', ...removed]);
    }
  }
  await runGit(source, ['stash', 'push', '-m', `Git4Code: Shelve ${name}`, ...pathspecs], { pathspecMagic: true });
  try {
    await writePatch(source, shelf.patch, ['stash@{0}^1', 'stash@{0}']);
    const { size } = await fs.stat(shelf.patch);
    if (size === 0) {
      throw new Error('The patch of the shelf is empty.');
    }
    await fs.writeFile(path.join(directory, `${id}.json`), JSON.stringify(shelf, null, 2));
  } catch (error) {
    // Nothing is lost: the changes go back from the stash to the working tree.
    await runGit(source, ['stash', 'pop', '--index'], { pathspecMagic: true }).catch(() =>
      runGit(source, ['stash', 'pop'], { pathspecMagic: true }),
    );
    await fs.rm(shelf.patch, { force: true });
    throw error;
  }
  await runGit(source, ['stash', 'drop'], { pathspecMagic: true });
  return shelf;
}

/**
 * The content a file has with the shelf applied to its base commit; empty for a file the shelf deletes.
 * The patch is applied to a temporary index, so neither the working tree nor the index of the repository change.
 */
export async function shelvedFileContent(source: GitSource, shelf: Shelf, relativePath: string): Promise<string> {
  if (!shelf.base) {
    throw new Error('The shelf does not record the commit it was made on.');
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-shelf-'));
  const options = { env: { GIT_INDEX_FILE: path.join(directory, 'index') } };
  try {
    await runGit(source, ['read-tree', shelf.base], options);
    await runGit(source, ['apply', '--cached', '--whitespace=nowarn', shelf.patch], options);
    // `:<path>` names the file in the (temporary) index.
    return await runGit(source, ['show', `:${relativePath}`], options).catch(() => '');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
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
