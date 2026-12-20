/**
 * Typed messages and data between the extension host and the Log webview.
 * This file must not import 'vscode', Node or DOM APIs: both sides compile it.
 */

export type RefKind = 'head' | 'local' | 'remote' | 'tag';

export interface LogRef {
  kind: RefKind;
  /** Short name: `main`, `origin/main`, `v1.0`, `HEAD`. */
  name: string;
  /** Local branch that is checked out. */
  current?: boolean;
  /** Local branch: commits it has that its upstream does not (outgoing), and the other way round (incoming). */
  ahead?: number;
  behind?: number;
  /** Local branch: the remote branch it tracks, `origin/main`. */
  upstream?: string;
  /** Branch marked as favorite (or master/main by default): a star, listed right after the current branch. */
  favorite?: boolean;
}

const REF_PREFIX: Record<RefKind, string> = {
  head: '',
  local: 'refs/heads/',
  remote: 'refs/remotes/',
  tag: 'refs/tags/',
};

export function fullRefName(ref: LogRef): string {
  return REF_PREFIX[ref.kind] + ref.name;
}

/** The ref of a full ref name; undefined for refs the log does not show (stash, notes, ...). */
export function parseRefName(fullName: string): LogRef | undefined {
  if (fullName === 'HEAD') {
    return { kind: 'head', name: 'HEAD' };
  }
  for (const kind of ['local', 'remote', 'tag'] as const) {
    if (fullName.startsWith(REF_PREFIX[kind])) {
      return { kind, name: fullName.slice(REF_PREFIX[kind].length) };
    }
  }
  return undefined;
}

export interface LogRepository {
  /** File system path of the repository root; identifies the repository in messages. */
  root: string;
  /** Name of the repository folder. */
  name: string;
}

/** Where the next page of a log over several repositories starts: per repository root the number of commits to skip. */
export type LogCursor = Record<string, number>;

export interface LogCommit {
  /** Root of the repository the commit belongs to. */
  root: string;
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  /** Name of the committer; the table marks the author with `*` when it is someone else. */
  committer?: string;
  /** Author time in seconds since the epoch. */
  authorTime: number;
  /** Commit time in seconds since the epoch: the order of the log (--date-order). */
  commitTime: number;
  subject: string;
  /** Refs that point to this commit. */
  refs: LogRef[];
  /** File history: the path of the file in this commit, relative to the repository root (it differs before a rename). */
  path?: string;
}

export interface LogFilters {
  /** Text or hash. */
  text: string;
  regex: boolean;
  matchCase: boolean;
  /** Full ref name (`refs/heads/main`, `HEAD`, see `fullRefName`); empty: all branches. */
  branch: string;
  /** Author name; empty: all users. */
  user: string;
  /** Milliseconds since the epoch. */
  since?: number;
  until?: number;
  /** Absolute file system paths with forward slashes; a repository that contains none of them shows no commits. */
  paths: string[];
  /** Roots of the repositories to show; empty or missing: all. */
  roots?: string[];
  /** Follows the renames of the file (file history); needs exactly one path. */
  follow?: boolean;
  /** SmartSort: the commits of a merged branch come directly below the merge commit instead of in date order. */
  topoOrder?: boolean;
}

export const EMPTY_FILTERS: LogFilters = { text: '', regex: false, matchCase: false, branch: '', user: '', paths: [] };

/** With these filters the list is not the full history, so parents of a commit may be missing. */
export function isFiltered(filters: LogFilters): boolean {
  return (
    filters.text !== '' ||
    filters.user !== '' ||
    filters.since !== undefined ||
    filters.until !== undefined ||
    filters.paths.length > 0
  );
}

export type FileStatus = 'modified' | 'added' | 'deleted' | 'renamed';

export interface CommitFile {
  /** Path relative to the repository root, with forward slashes. */
  path: string;
  /** Previous path of a renamed file. */
  originalPath?: string;
  status: FileStatus;
}

export interface CommitDetails {
  hash: string;
  /** Full commit message. */
  message: string;
  author: string;
  authorEmail: string;
  authorTime: number;
  committer: string;
  committerEmail: string;
  commitTime: number;
  /** Changes against the first parent. */
  files: CommitFile[];
}

export interface LogInit {
  /** The repositories the log shows; empty: no repository. */
  repositories: LogRepository[];
  /** user.name of the first repository, for the user filter "me". */
  me: string;
  /** The branches and tags of all repositories (each name once), for the branches tree and the branch filter. */
  refs: LogRef[];
}

export type LogToWebview =
  /** Sent on start and whenever the repository or its refs changed; the webview reloads its commits. */
  | { type: 'init'; init: LogInit }
  /**
   * `first`: the first page of a load, which replaces the commits shown. `next`: where the following page starts;
   * undefined: the log ends here.
   */
  | { type: 'commits'; request: number; first: boolean; commits: LogCommit[]; next?: LogCursor }
  | { type: 'details'; details: CommitDetails }
  /** Branches that contain the commit; arrives after the details. */
  | { type: 'containingBranches'; hash: string; branches: string[] }
  | { type: 'error'; request?: number; message: string }
  /** Answer to pickPaths. */
  | { type: 'paths'; paths: string[] }
  /** Clears the filters and selects the commit (Select in Git Log). */
  | { type: 'select'; hash: string }
  /** Answer to combinedFiles; `key` are the hashes joined by commas. */
  | { type: 'combinedFiles'; key: string; files: CommitFile[] }
  /** Commits of the shown branch whose change the current branch already contains. */
  | { type: 'cherryPicked'; request: number; hashes: string[] }
  /** Selects the commit within the current filters (Go To Hash/Branch/Tag). */
  | { type: 'goTo'; hash: string }
  /**
   * Shows the history of a file or folder on the current branch (Show History). Without `path` the history of the
   * whole repository `root`: the paths filter is cleared.
   */
  | { type: 'history'; path?: string; root?: string; follow: boolean };

export type LogFromWebview =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'goToRef' }
  /** Toolbar of the branches tree; `ref` is the selected branch for `actions`. */
  | { type: 'branchAction'; action: 'newBranch' | 'fetch' | 'actions' | 'favorite'; ref?: string }
  /** Without `cursor`: the first page. */
  | { type: 'load'; request: number; filters: LogFilters; cursor?: LogCursor }
  | { type: 'details'; root: string; hash: string }
  /** With `base` the diff spans several commits: from before `base` (the oldest) to `hash` (the newest). */
  | { type: 'showDiff'; root: string; hash: string; file: CommitFile; base?: string }
  /** Asks for the files changed by any of the commits (newest first) of one repository. */
  | { type: 'combinedFiles'; root: string; hashes: string[] }
  | { type: 'pickPaths' };

/** Number of commits per `load` request. */
export const LOG_PAGE_SIZE = 500;
