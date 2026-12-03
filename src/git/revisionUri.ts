import * as path from 'node:path';
import * as vscode from 'vscode';
import type { API } from '../typings/git';
import { runGit, type GitSource } from './exec';

/** Scheme of the empty documents that stand in for a file that does not exist in a revision. */
const EMPTY_SCHEME = 'git4code-empty';

/** Serves the empty documents; register once on activation. */
export function registerEmptyRevisions(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(EMPTY_SCHEME, {
    provideTextDocumentContent: () => '',
  });
}

/** An empty document named like the file, so that the diff editor picks the same language. */
export function emptyRevisionUri(file: vscode.Uri): vscode.Uri {
  return file.with({ scheme: EMPTY_SCHEME, query: '', fragment: '' });
}

/** Whether `file` (a path in the work tree of the repository) exists in the revision. */
export async function existsInRevision(source: GitSource, file: vscode.Uri, ref: string): Promise<boolean> {
  const relativePath = path.relative(source.root, file.fsPath).split(path.sep).join('/');
  try {
    await runGit(source, ['cat-file', '-e', `${ref}:${relativePath}`]);
    return true;
  } catch {
    return false;
  }
}

/** The commit a ref points to now, or undefined if it names none (e.g. the parent of a root commit). */
async function resolveCommit(source: GitSource, ref: string): Promise<string | undefined> {
  try {
    return (await runGit(source, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
  } catch {
    return undefined;
  }
}

/**
 * The document of the file in a revision for one side of a diff. A file that does not exist there
 * (added, deleted, the parent of a root commit) is shown as empty: the Git extension cannot open it.
 * The URI names the commit, not the ref: VS Code keeps a loaded document by its URI, so a branch name
 * (`refs/remotes/origin/main`, `HEAD`) would keep showing the content from before a fetch or commit.
 */
export async function revisionUri(api: API, root: string, file: vscode.Uri, ref: string): Promise<vscode.Uri> {
  const source = { gitPath: api.git.path, root };
  const commit = await resolveCommit(source, ref);
  return commit && (await existsInRevision(source, file, commit)) ? api.toGitUri(file, commit) : emptyRevisionUri(file);
}
