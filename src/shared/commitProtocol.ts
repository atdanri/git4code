/**
 * Typed messages between the extension host and the Commit webview.
 * This file must not import 'vscode', Node or DOM APIs: both sides compile it.
 */

export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'conflict' | 'unversioned';

export interface ChangeItem {
  /** Unique within the view: repository root + path. */
  id: string;
  /** File system path of the repository root. */
  repo: string;
  /** Path relative to the repository root, with forward slashes. */
  path: string;
  /** Previous path of a renamed file, relative to the repository root. */
  originalPath?: string;
  kind: ChangeKind;
}

export interface RepositoryInfo {
  root: string;
  name: string;
}

export interface CommitViewState {
  repositories: RepositoryInfo[];
  /** Tracked files that differ from HEAD (staged or not). */
  changes: ChangeItem[];
  unversioned: ChangeItem[];
}

export type ToWebview =
  | { type: 'state'; state: CommitViewState }
  /** Replaces the commit message, e.g. with the message of the commit to amend. */
  | { type: 'message'; text: string }
  | { type: 'committed' }
  | { type: 'busy'; busy: boolean }
  /** Includes all changes into the commit (Commit… action). */
  | { type: 'checkAll' }
  /** Includes exactly these changes into the commit (Commit File… action). */
  | { type: 'check'; ids: string[] };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'refresh' }
  /** Lets the user pick one of the recent commit messages. */
  | { type: 'messageHistory' }
  | { type: 'showDiff'; ids: string[] }
  | { type: 'jumpToSource'; ids: string[] }
  | { type: 'rollback'; ids: string[] }
  /** `ids`: the included changes; their repositories decide which commit message is loaded. */
  | { type: 'amend'; enabled: boolean; ids: string[] }
  | { type: 'commit'; ids: string[]; message: string; amend: boolean; push: boolean };

export function changeId(repo: string, path: string): string {
  return `${repo}\n${path}`;
}

/** Id of an unversioned file whose path also has a tracked change (an index deletion after `git rm --cached`). */
export function unversionedId(repo: string, path: string): string {
  return `${changeId(repo, path)}\nunversioned`;
}
