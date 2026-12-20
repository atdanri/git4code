/**
 * Typed messages between the extension host and the Push dialog.
 * This file must not import 'vscode', Node or DOM APIs: both sides compile it.
 */
import type { CommitFile } from './logProtocol';

/**
 * Push tags (GitPushTagMode): not at all, all tags (`--tags`, "All") or the annotated tags of the pushed commits
 * (`--follow-tags`, "Current Branch").
 */
export type PushTags = false | 'all' | 'follow';

export interface PushCommit {
  hash: string;
  subject: string;
  author: string;
  /** Author time in seconds since the epoch. */
  time: number;
}

export interface PushState {
  /** Name of the repository folder. */
  repository: string;
  /** The local branch that is pushed. */
  branch: string;
  remotes: string[];
  remote: string;
  /** Name of the branch on the remote. */
  target: string;
  /** The target branch does not exist on the remote yet. */
  isNew: boolean;
  commits: PushCommit[];
  /** There are more commits than the dialog lists. */
  more: boolean;
}

export type PushToWebview =
  | { type: 'state'; state: PushState }
  | { type: 'files'; hash: string; files: CommitFile[] }
  | { type: 'busy'; busy: boolean };

export type PushFromWebview =
  | { type: 'ready' }
  /** The user changed the remote or the target branch; the commits to push are computed again. */
  | { type: 'target'; remote: string; target: string }
  | { type: 'files'; hash: string }
  | { type: 'showDiff'; hash: string; file: CommitFile }
  | { type: 'push'; remote: string; target: string; force: boolean; tags: PushTags }
  | { type: 'cancel' };
