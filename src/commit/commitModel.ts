import * as path from 'node:path';
import {
  changeId,
  type ChangeItem,
  type ChangeKind,
  type CommitViewState,
  unversionedId,
} from '../shared/commitProtocol';
import type { API, Change, Repository } from '../typings/git';

/**
 * Numeric values of `Status` in git.d.ts. It is an ambient const enum there,
 * which cannot be used as a value with isolatedModules.
 */
const Status = {
  INDEX_MODIFIED: 0,
  INDEX_ADDED: 1,
  INDEX_DELETED: 2,
  INDEX_RENAMED: 3,
  INDEX_COPIED: 4,
  MODIFIED: 5,
  DELETED: 6,
  UNTRACKED: 7,
  IGNORED: 8,
  INTENT_TO_ADD: 9,
  INTENT_TO_RENAME: 10,
  TYPE_CHANGED: 11,
  ADDED_BY_US: 12,
  BOTH_MODIFIED: 18,
} as const;

export interface RawChange {
  path: string;
  originalPath?: string;
  status: number;
}

export function classify(status: number): ChangeKind | undefined {
  if (status >= Status.ADDED_BY_US && status <= Status.BOTH_MODIFIED) {
    return 'conflict';
  }
  switch (status) {
    case Status.INDEX_ADDED:
    case Status.INDEX_COPIED:
    case Status.INTENT_TO_ADD:
      return 'added';
    case Status.INDEX_RENAMED:
    case Status.INTENT_TO_RENAME:
      return 'renamed';
    case Status.INDEX_DELETED:
    case Status.DELETED:
      return 'deleted';
    case Status.INDEX_MODIFIED:
    case Status.MODIFIED:
    case Status.TYPE_CHANGED:
      return 'modified';
    case Status.UNTRACKED:
      return 'unversioned';
    default:
      return undefined; // ignored files
  }
}

/** A file can appear staged and unstaged at once; the higher rank decides how it is shown. */
const RANK: Record<ChangeKind, number> = {
  unversioned: 0,
  modified: 1,
  deleted: 2,
  renamed: 3,
  added: 4,
  conflict: 5,
};

/**
 * The original has no index in its commit dialog: one entry per file that differs from HEAD.
 * Staged and unstaged changes of the same file are merged into one entry.
 * An untracked file is always listed as unversioned, also next to the index deletion of the same path
 * (`git rm --cached`): the two are separate changes, as in the original.
 */
export function mergeChanges(
  repo: string,
  raw: readonly RawChange[],
): Pick<CommitViewState, 'changes' | 'unversioned'> {
  const byPath = new Map<string, ChangeItem>();
  const untracked = new Set<string>();
  for (const change of raw) {
    const kind = classify(change.status);
    if (kind === 'unversioned') {
      untracked.add(change.path);
      continue;
    }
    if (!kind) {
      continue;
    }
    const existing = byPath.get(change.path);
    if (existing && RANK[existing.kind] >= RANK[kind]) {
      continue;
    }
    byPath.set(change.path, {
      id: changeId(repo, change.path),
      repo,
      path: change.path,
      originalPath: kind === 'renamed' ? change.originalPath : existing?.originalPath,
      kind,
    });
  }
  return {
    changes: [...byPath.values()],
    unversioned: [...untracked].map((file) => ({
      id: byPath.has(file) ? unversionedId(repo, file) : changeId(repo, file),
      repo,
      path: file,
      kind: 'unversioned',
    })),
  };
}

/** The changes with the given ids, and how many of the ids no longer resolve. */
export function resolveChanges(
  known: ReadonlyMap<string, ChangeItem>,
  ids: readonly string[],
): { items: ChangeItem[]; missing: number } {
  const items = ids.flatMap((id) => known.get(id) ?? []);
  return { items, missing: ids.length - items.length };
}

function toRaw(root: string, change: Change): RawChange {
  const relative = (fsPath: string): string => path.relative(root, fsPath).split(path.sep).join('/');
  const target = change.renameUri ?? change.uri;
  return {
    path: relative(target.fsPath),
    originalPath: change.renameUri ? relative(change.originalUri.fsPath) : undefined,
    status: change.status,
  };
}

export function repositoryChanges(repository: Repository): Pick<CommitViewState, 'changes' | 'unversioned'> {
  const root = repository.rootUri.fsPath;
  const state = repository.state;
  const all = [...state.mergeChanges, ...state.indexChanges, ...state.workingTreeChanges, ...state.untrackedChanges];
  return mergeChanges(
    root,
    all.map((change) => toRaw(root, change)),
  );
}

/**
 * The changes at or below the given files and folders (absolute file system paths).
 * A folder above a repository root covers all changes of that repository.
 */
export function changesBelow<T extends { repo: string; path: string }>(
  items: readonly T[],
  targets: readonly string[],
): T[] {
  return items.filter((item) => {
    const file = path.join(item.repo, item.path);
    return targets.some((target) => {
      // path.relative compares the way the platform does (case-insensitive on Windows).
      const relative = path.relative(target, file);
      return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    });
  });
}

export function collectState(api: API): CommitViewState {
  const result: CommitViewState = { repositories: [], changes: [], unversioned: [] };
  for (const repository of api.repositories) {
    const root = repository.rootUri.fsPath;
    result.repositories.push({ root, name: path.basename(root) });
    const { changes, unversioned } = repositoryChanges(repository);
    result.changes.push(...changes);
    result.unversioned.push(...unversioned);
  }
  return result;
}
