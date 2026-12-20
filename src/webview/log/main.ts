/**
 * The Log webview: branches tree, filters, commit table with graph, and the details of the selected commit.
 * This file holds the state of the log and wires the parts together; the parts that need no state of
 * their own are in the modules next to it.
 */
import { shortHash } from '../../shared/hash';
import {
  GraphLayout,
  MAX_ALIGNED_GRAPH_WIDTH,
  recommendedGraphWidth,
  visibleGraphRow,
  WIDTH_SAMPLE_SIZE,
  type GraphRow,
} from '../../shared/logGraph';
import {
  EMPTY_FILTERS,
  fullRefName,
  isFiltered,
  parseRefName,
  type CommitDetails,
  type CommitFile,
  type LogCommit,
  type LogCursor,
  type LogFilters,
  type LogInit,
  type LogRef,
  type LogToWebview,
} from '../../shared/logProtocol';
import {
  authorOnDate,
  commitNotFound,
  committedBy,
  dateRange,
  inBranches,
  showingSelectedCommits,
  Strings,
} from '../../strings';
import { byId, codicon, element } from '../dom';
import { fileNodes } from './fileNodes';
import { branchPopup, datePopup, userPopup, type DatePreset } from './filterPopups';
import { authorPresentation, dateFormat, formatCommitTime, timeFormat } from './format';
import { GRAPH_COLORS, linearGraphRow, renderGraphCell, ROW_HEIGHT } from './graphCell';
import { initLayout } from './layout';
import { closePopup, closePopupWhenLeft, isPopupOpen, openPopup, popupItem } from './popup';
import { compactRefElements, fitRefLabels, refElements } from './refElements';
import { TreeView, type TreeNode } from './treeView';
import { saved, vscode } from './vscodeApi';

/** Height of the row with the column titles, which stays at the top of the list. */
const HEADER_HEIGHT = 22;
/** Rows are rendered in chunks of this size around the visible area. */
const CHUNK = 20;
const DAY = 24 * 60 * 60 * 1000;
/** Select in Git Log gives up after this many commits. */
const MAX_SEARCHED_COMMITS = 20000;
/** The details list this many of the branches that contain a commit, until "Show all". */
const SHOWN_BRANCHES = 6;

const list = byId('list', HTMLDivElement);
const rowsElement = byId('rows', HTMLDivElement);
const statusElement = byId('status', HTMLDivElement);
const textInput = byId('textFilter', HTMLInputElement);
const regexButton = byId('regex', HTMLButtonElement);
const matchCaseButton = byId('matchCase', HTMLButtonElement);
const smartSortButton = byId('smartSort', HTMLButtonElement);
const branchSearch = byId('branchSearch', HTMLInputElement);
const commitDetails = byId('commitDetails', HTMLDivElement);

let init: LogInit = { repositories: [], me: '', refs: [] };
/** The remote branch each local branch tracks, for the labels `origin & main`. */
let upstreams = new Map<string, string>();
const upstreamOf = (branch: string): string | undefined => upstreams.get(branch);
let filters: LogFilters = {
  ...EMPTY_FILTERS,
  ...saved.filters,
  // Earlier versions kept paths relative to the one repository of the log.
  paths: (saved.filters?.paths ?? []).filter((candidate) => /^(\/|[A-Za-z]:\/)/.test(candidate)),
};
let datePreset = saved.datePreset;
/** SmartSort; kept apart from the filters, which other actions reset. */
let topoOrder = saved.topoOrder ?? false;

let commits: LogCommit[] = [];
/** Graph rows of `commits`; empty while a filter hides parts of the history. */
let graph: GraphRow[] = [];
let graphLayout = new GraphLayout();
/** Lanes every graph cell takes at least, so that the subjects line up (GraphCommitCellUtil.getGraphWidth). */
let alignedGraphWidth = 0;
const indexByHash = new Map<string, number>();
/** Number of the current load; answers to older ones are dropped. */
let request = 0;
let requestFiltered = false;
let loading = false;
/** `skip` of the next page; undefined: everything is loaded. */
let next: LogCursor | undefined;
let errorMessage: string | undefined;
let notice: string | undefined;
let noticeTimer: number | undefined;
/** The commit whose details are shown; with several selected commits the one selected last. */
let selectedHash: string | undefined;
/** All selected commits, including `selectedHash`. */
const selection = new Set<string>();
/** Start of a Shift range. */
let anchorHash: string | undefined;
/** Commit to select as soon as it is loaded (Select in Git Log). */
let pendingSelect: string | undefined;
let renderedFirst = -1;
let renderedLast = -1;
let detailsTimer: number | undefined;
let textTimer: number | undefined;
const detailsCache = new Map<string, CommitDetails>();
const containingBranches = new Map<string, string[]>();
/** Commits that are part of the current branch of their repository, and the parents still to come. */
const currentBranchCommits = new Set<string>();
const awaitedByHead = new Set<string>();
/** Changed files of a selection of several commits, by their hashes joined with commas. */
const combinedFiles = new Map<string, CommitFile[]>();
/** Commits of the shown branch that the current branch already contains under another hash. */
const cherryPicked = new Set<string>();
let showAllBranches = false;

function persist(): void {
  vscode.setState({ filters, topoOrder, datePreset, ...viewLayout.state() });
}

// ---------------------------------------------------------------------------------------------
// Loading

function effectiveFilters(): LogFilters {
  const since = datePreset === 'day' ? Date.now() - DAY : datePreset === 'week' ? Date.now() - 7 * DAY : filters.since;
  return { ...filters, since, topoOrder };
}

function reload(): void {
  const current = effectiveFilters();
  request++;
  requestFiltered = isFiltered(current);
  loading = true;
  errorMessage = undefined;
  vscode.postMessage({ type: 'load', request, filters: current });
  updateStatus();
}

function loadMore(): void {
  if (next === undefined || loading) {
    return;
  }
  loading = true;
  vscode.postMessage({ type: 'load', request, filters: effectiveFilters(), cursor: next });
}

function applyFilters(): void {
  persist();
  updateFilterButtons();
  branchTree.selectedKey = filters.branch === '' ? undefined : filters.branch;
  branchTree.render();
  reload();
}

function showNotice(text: string): void {
  notice = text;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice = undefined;
    updateStatus();
  }, 5000);
  updateStatus();
}

function updateStatus(): void {
  const empty = commits.length === 0;
  const text =
    errorMessage ??
    notice ??
    (!empty
      ? ''
      : loading
        ? Strings.logLoading
        : requestFiltered || filters.branch !== ''
          ? Strings.logNoCommitsMatching
          : Strings.logNoCommits);
  statusElement.textContent = text;
  statusElement.hidden = text === '';
  statusElement.classList.toggle('error', errorMessage !== undefined);
  statusElement.classList.toggle('overlay', !empty);
}

/**
 * Marks the commits that the checked out commit of their repository contains (the highlighting of the
 * current branch in the original). Children come before their parents, so one pass over a page is enough.
 */
function markCurrentBranch(page: readonly LogCommit[]): void {
  for (const commit of page) {
    if (isHeadCommit(commit) || awaitedByHead.has(commit.hash)) {
      currentBranchCommits.add(commit.hash);
      for (const parent of commit.parents) {
        awaitedByHead.add(parent);
      }
    }
  }
}

function onCommits(first: boolean, page: LogCommit[], nextCursor: LogCursor | undefined): void {
  loading = false;
  if (first) {
    commits = [];
    graph = [];
    graphLayout = new GraphLayout();
    indexByHash.clear();
    cherryPicked.clear();
    currentBranchCommits.clear();
    awaitedByHead.clear();
  }
  // A commit an earlier page already listed (working trees of one repository) is not listed twice.
  const fresh = page.filter((commit) => !indexByHash.has(commit.hash));
  for (const commit of fresh) {
    indexByHash.set(commit.hash, commits.length);
    commits.push(commit);
  }
  if (!requestFiltered) {
    graph.push(...graphLayout.append(fresh));
    markCurrentBranch(fresh);
    // Only the rows the width is computed from: mapping every loaded row would make each page slower.
    const sample = graph.slice(0, WIDTH_SAMPLE_SIZE);
    alignedGraphWidth = Math.min(
      MAX_ALIGNED_GRAPH_WIDTH,
      recommendedGraphWidth(sample.map((row, index) => visibleGraphRow(row, index, graphLayout.spans))),
    );
  }
  next = nextCursor;

  if (pendingSelect !== undefined) {
    resolvePendingSelect();
  } else if (first && selectedHash !== undefined && !indexByHash.has(selectedHash)) {
    setSelection(undefined);
    showDetails();
  }
  updateStatus();
  renderRows(true);
}

/** Selects the commit that is waiting to be selected, or loads further pages until it shows up. */
function resolvePendingSelect(): void {
  if (pendingSelect === undefined) {
    return;
  }
  const index = indexByHash.get(pendingSelect);
  if (index !== undefined) {
    pendingSelect = undefined;
    setSelection(commits[index]?.hash);
    showAllBranches = false;
    scrollToIndex(index);
    showDetails();
  } else if (next !== undefined && commits.length < MAX_SEARCHED_COMMITS) {
    loadMore();
  } else if (!loading) {
    showNotice(commitNotFound(shortHash(pendingSelect)));
    pendingSelect = undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Commit table

/** The graph row of a commit; with filters the list is not a graph and all commits form one line. */
function graphRowAt(index: number): GraphRow {
  const row = graph[index];
  return row
    ? visibleGraphRow(row, index, graphLayout.spans)
    : linearGraphRow(index > 0, index < commits.length - 1 || next !== undefined);
}

/** Whether HEAD of its repository points to the commit. */
function isHeadCommit(commit: LogCommit): boolean {
  return commit.refs.some((ref) => ref.current === true || ref.kind === 'head');
}

/** The repository of a loaded commit. */
function rootOf(hash: string): string | undefined {
  return commits[indexByHash.get(hash) ?? -1]?.root;
}

/**
 * The selected commits that belong to the repository of the commit selected last, in the order of the log.
 * Details and actions for several commits apply to these.
 */
function selectedInRepository(): string[] {
  const root = selectedHash === undefined ? undefined : rootOf(selectedHash);
  return selectedHashes().filter((hash) => rootOf(hash) === root);
}

/**
 * With several repositories every row starts with a colored bar for its repository (the root column of the original).
 */
function rootMarker(commit: LogCommit): HTMLElement[] {
  if (init.repositories.length < 2) {
    return [];
  }
  const index = init.repositories.findIndex((repository) => repository.root === commit.root);
  const marker = element('span', `root-marker root-${Math.max(0, index) % GRAPH_COLORS}`);
  marker.title = init.repositories[index]?.name ?? commit.root;
  return [marker];
}

/** A path of the paths filter as shown to the user: relative to its repository. */
function displayPath(absolute: string): string {
  for (const repository of init.repositories) {
    const root = repository.root.replaceAll('\\', '/');
    if (absolute.toLowerCase() === root.toLowerCase()) {
      return repository.name;
    }
    if (absolute.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
      const inside = absolute.slice(root.length + 1);
      return init.repositories.length > 1 ? `${repository.name}/${inside}` : inside;
    }
  }
  return absolute;
}

function commitRow(index: number, commit: LogCommit): HTMLElement {
  const row = element('div', 'commit');
  row.style.top = `${index * ROW_HEIGHT}px`;
  row.dataset.index = String(index);
  const selected = selection.has(commit.hash);
  // Actions on several commits stay within the repository of the commit under the pointer.
  const hashes =
    selected && selection.size > 1 ? selectedHashes().filter((hash) => rootOf(hash) === commit.root) : [commit.hash];
  row.dataset.vscodeContext = JSON.stringify({
    webviewSection: 'commit',
    root: commit.root,
    hash: commit.hash,
    // In the order of the log, newest first.
    hashes,
    multiple: hashes.length > 1,
    // Merge commits cannot be reverted (GitRevertAction).
    merge: hashes.some((hash) => (commits[indexByHash.get(hash) ?? -1]?.parents.length ?? 0) > 1),
    preventDefaultContextMenuItems: true,
  });
  row.classList.toggle('selected', selected);
  row.setAttribute('aria-selected', String(selected));
  row.setAttribute('role', 'option');
  const refs = element('span', 'refs');
  refs.append(...compactRefElements(commit.refs, upstreamOf));
  row.append(
    ...rootMarker(commit),
    renderGraphCell(graphRowAt(index), isHeadCommit(commit), graph.length > 0 ? alignedGraphWidth : 0),
    element('span', 'subject', commit.subject),
    refs,
    element('span', 'author', authorPresentation(commit.author, commit.committer)),
    element('span', 'date', formatCommitTime(commit.authorTime)),
    element('span', 'hash', shortHash(commit.hash)),
  );
  row.classList.toggle('current-branch', currentBranchCommits.has(commit.hash));
  // Merge commits in gray (MergeCommitsHighlighter, on by default).
  row.classList.toggle('merge', commit.parents.length > 1);
  const picked = cherryPicked.has(commit.hash);
  row.classList.toggle('cherry-picked', picked);
  row.title = picked ? `${commit.subject} (${Strings.logCherryPicked})` : commit.subject;
  return row;
}

function renderRows(force = false): void {
  const chunkHeight = CHUNK * ROW_HEIGHT;
  const first = Math.max(0, (Math.floor(list.scrollTop / chunkHeight) - 1) * CHUNK);
  const last = Math.min(commits.length, (Math.ceil((list.scrollTop + list.clientHeight) / chunkHeight) + 1) * CHUNK);
  if (force || first !== renderedFirst || last !== renderedLast) {
    renderedFirst = first;
    renderedLast = last;
    rowsElement.style.height = `${commits.length * ROW_HEIGHT}px`;
    selectedHashesCache = undefined;
    const rows: HTMLElement[] = [];
    for (let index = first; index < last; index++) {
      const commit = commits[index];
      if (commit) {
        rows.push(commitRow(index, commit));
      }
    }
    rowsElement.replaceChildren(...rows);
    fitRefLabels(rowsElement);
  }
  // Lazy loading: the next page is requested shortly before its first row scrolls into view.
  if (last > commits.length - 100 && pendingSelect === undefined) {
    loadMore();
  }
}

function scrollToIndex(index: number): void {
  const top = index * ROW_HEIGHT;
  // The column titles cover the top of the list.
  const height = list.clientHeight - HEADER_HEIGHT;
  if (top < list.scrollTop) {
    list.scrollTop = top;
  } else if (top + ROW_HEIGHT > list.scrollTop + height) {
    list.scrollTop = top + ROW_HEIGHT - height;
  }
}

/** Selects one commit, or none. */
function setSelection(hash: string | undefined): void {
  selectedHash = hash;
  anchorHash = hash;
  selection.clear();
  if (hash !== undefined) {
    selection.add(hash);
  }
}

let selectedHashesCache: string[] | undefined;

/** The selected commits in the order of the log. */
function selectedHashes(): string[] {
  selectedHashesCache ??= [...selection]
    .map((hash) => indexByHash.get(hash))
    .filter((index) => index !== undefined)
    .sort((a, b) => a - b)
    .flatMap((index) => commits[index]?.hash ?? []);
  return selectedHashesCache;
}

type SelectMode = 'single' | 'toggle' | 'range' | 'context';

function selectIndex(index: number, mode: SelectMode = 'single'): void {
  const commit = commits[Math.max(0, Math.min(commits.length - 1, index))];
  // The context menu applies to the selection if the row under the pointer is part of it.
  if (!commit || (mode === 'context' && selection.has(commit.hash))) {
    return;
  }
  if (mode === 'single' && commit.hash === selectedHash && selection.size === 1) {
    return;
  }
  selectedHashesCache = undefined;
  const anchor = anchorHash === undefined ? undefined : indexByHash.get(anchorHash);
  if (mode === 'range' && anchor !== undefined) {
    const target = indexByHash.get(commit.hash) ?? anchor;
    selection.clear();
    for (let i = Math.min(anchor, target); i <= Math.max(anchor, target); i++) {
      const hash = commits[i]?.hash;
      if (hash !== undefined) {
        selection.add(hash);
      }
    }
    selectedHash = commit.hash;
  } else if (mode === 'toggle' && selection.has(commit.hash)) {
    if (selection.size > 1) {
      selection.delete(commit.hash);
      if (selectedHash === commit.hash) {
        selectedHash = selectedHashes().find((hash) => hash !== commit.hash) ?? [...selection][0];
      }
    }
    anchorHash = commit.hash;
  } else if (mode === 'toggle') {
    selection.add(commit.hash);
    selectedHash = commit.hash;
    anchorHash = commit.hash;
  } else {
    setSelection(commit.hash);
  }
  showAllBranches = false;
  scrollToIndex(indexByHash.get(commit.hash) ?? 0);
  renderRows(true);
  showDetails();
}

list.addEventListener('scroll', () => {
  renderRows();
});
// With another width the labels have to be fitted anew, so the rows are rendered again.
new ResizeObserver(() => {
  renderRows(true);
}).observe(list);

// Any mouse button selects, so that the context menu applies to the row under the pointer.
rowsElement.addEventListener('mousedown', (event) => {
  const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.commit') : null;
  if (row?.dataset.index !== undefined) {
    const mode: SelectMode =
      event.button !== 0 ? 'context' : event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'single';
    selectIndex(Number(row.dataset.index), mode);
  }
});

list.addEventListener('keydown', (event) => {
  const current = selectedHash === undefined ? -1 : (indexByHash.get(selectedHash) ?? -1);
  const page = Math.max(1, Math.floor((list.clientHeight - HEADER_HEIGHT) / ROW_HEIGHT) - 1);
  const targets: Record<string, number> = {
    ArrowDown: current + 1,
    ArrowUp: current - 1,
    PageDown: current + page,
    PageUp: current - page,
    Home: 0,
    End: commits.length - 1,
  };
  const target = targets[event.key];
  if (target !== undefined) {
    event.preventDefault();
    selectIndex(target, event.shiftKey ? 'range' : 'single');
  }
});

// ---------------------------------------------------------------------------------------------
// Details of the selected commit

const filesTree = new TreeView<CommitFile>(
  byId('files', HTMLDivElement),
  new Set(),
  {
    open: (node) => {
      if (!node.data || selectedHash === undefined) {
        return;
      }
      const root = rootOf(selectedHash);
      if (root === undefined) {
        return;
      }
      const hashes = selectedInRepository();
      const [newest] = hashes;
      const oldest = hashes[hashes.length - 1];
      if (hashes.length > 1 && newest !== undefined && oldest !== undefined) {
        // The change of the file over all selected commits.
        vscode.postMessage({ type: 'showDiff', root, hash: newest, base: oldest, file: node.data });
      } else {
        vscode.postMessage({ type: 'showDiff', root, hash: selectedHash, file: node.data });
      }
    },
  },
  Strings.logNoCommitsSelected,
);

/** Name and address of a user (VcsUserUtil.toExactString): without brackets when the address is empty. */
function userText(name: string, email: string): string {
  return email === '' ? name : `${name} <${email}>`;
}

function renderDetails(): void {
  const details = selectedHash === undefined ? undefined : detailsCache.get(selectedHash);
  const commit = selectedHash === undefined ? undefined : commits[indexByHash.get(selectedHash) ?? -1];
  filesTree.selectedKey = undefined;
  // Several commits: the files any of them changed. One commit: its files.
  const several = selectedInRepository();
  const combined = several.length > 1 ? combinedFiles.get(several.join(',')) : undefined;
  const filesRoot = selectedHash === undefined ? undefined : rootOf(selectedHash);
  filesTree.setNodes(
    several.length > 1 ? fileNodes(combined ?? [], filesRoot) : details ? fileNodes(details.files, filesRoot) : [],
  );
  if (!details) {
    commitDetails.replaceChildren();
    return;
  }

  const [subject = '', ...body] = details.message.split('\n');
  const message = element('div', 'message');
  message.append(element('b', undefined, subject), body.join('\n').trimEnd() === '' ? '' : `\n${body.join('\n')}`);

  const authorDate = new Date(details.authorTime * 1000);
  const authored = authorOnDate(
    userText(details.author, details.authorEmail),
    dateFormat.format(authorDate),
    timeFormat.format(authorDate),
  );
  const author = element('div', 'meta', `${shortHash(details.hash)} ${authored}`);
  author.title = userText(details.author, details.authorEmail);
  const parts: HTMLElement[] = [message, author];

  if (details.committer !== details.author) {
    const commitDate = new Date(details.commitTime * 1000);
    const committer = element(
      'div',
      'meta',
      committedBy(
        userText(details.committer, details.committerEmail),
        dateFormat.format(commitDate),
        timeFormat.format(commitDate),
      ),
    );
    committer.title = userText(details.committer, details.committerEmail);
    parts.push(committer);
  }

  if (commit && commit.refs.length > 0) {
    const refs = element('div', 'refs');
    refs.append(...refElements(commit.refs, upstreamOf));
    parts.push(refs);
  }

  const branches = containingBranches.get(details.hash);
  const inBranchesLine = element('div', 'meta in-branches');
  if (!branches) {
    inBranchesLine.textContent = Strings.logInBranchesLoading;
  } else if (branches.length === 0) {
    inBranchesLine.textContent = Strings.logNotInAnyBranch;
  } else {
    const shown = showAllBranches ? branches : branches.slice(0, SHOWN_BRANCHES);
    inBranchesLine.textContent = `${inBranches(branches.length)} ${shown.join(', ')}`;
    if (shown.length < branches.length) {
      const showAll = element('a', undefined, Strings.logShowAll);
      showAll.href = '#';
      showAll.addEventListener('click', (event) => {
        event.preventDefault();
        showAllBranches = true;
        renderDetails();
      });
      inBranchesLine.append('… ', showAll);
    }
  }
  parts.push(inBranchesLine);
  if (selection.size > 1) {
    parts.push(element('div', 'meta', showingSelectedCommits(1, selection.size)));
  }
  commitDetails.replaceChildren(...parts);
}

function showDetails(): void {
  selectedHashesCache = undefined;
  renderDetails();
  clearTimeout(detailsTimer);
  const hash = selectedHash;
  const needsDetails = hash !== undefined && !(detailsCache.has(hash) && containingBranches.has(hash));
  const root = hash === undefined ? undefined : rootOf(hash);
  const hashes = selectedInRepository();
  const needsCombined = hashes.length > 1 && !combinedFiles.has(hashes.join(','));
  if (root !== undefined && (needsDetails || needsCombined)) {
    // Not for every row while the selection moves with a held arrow key.
    detailsTimer = window.setTimeout(() => {
      if (needsDetails) {
        vscode.postMessage({ type: 'details', root, hash });
      }
      if (needsCombined) {
        vscode.postMessage({ type: 'combinedFiles', root, hashes });
      }
    }, 80);
  }
}

// ---------------------------------------------------------------------------------------------
// Branches tree

const branchTree = new TreeView<string>(byId('branchTree', HTMLDivElement), new Set(['group:tags']), {
  select: (node) => {
    if (node.data !== undefined) {
      // Selecting a branch filters the log by it; selecting it again shows all branches.
      filters = { ...filters, branch: filters.branch === node.data ? '' : node.data };
      applyFilters();
    }
  },
});

function branchNodes(): TreeNode<string>[] {
  const query = branchSearch.value.trim().toLowerCase();
  const matches = (ref: LogRef): boolean => query === '' || ref.name.toLowerCase().includes(query);
  const leaf = (ref: LogRef, label = ref.name): TreeNode<string> => ({
    key: fullRefName(ref),
    label,
    icon: ref.kind === 'tag' ? 'tag' : ref.favorite ? 'star-full' : 'git-branch',
    className: `ref-${ref.current ? 'current' : ref.kind}${ref.favorite ? ' ref-favorite' : ''}`,
    // Incoming and outgoing commits of a local branch (BranchesTree: incomingOutgoingState), colored like the
    // Incoming and Outgoing icons of the original.
    badges: [
      ...(ref.behind ? [{ text: `↙${ref.behind}`, className: 'incoming' }] : []),
      ...(ref.ahead ? [{ text: `↗${ref.ahead}`, className: 'outgoing' }] : []),
    ],
    data: fullRefName(ref),
    context: { webviewSection: 'branch', ref: fullRefName(ref) },
    children: [],
  });
  const ofKind = (kind: LogRef['kind']): LogRef[] => init.refs.filter((ref) => ref.kind === kind && matches(ref));
  /**
   * Branches `feature/a` and `feature/b` under a folder `feature` ("Group by Directory", on by default in the
   * original). `prefix` keeps the keys of the folders unique across the groups; `cut` is the part of a name in
   * front of the path that is shown (the remote).
   */
  const grouped = (refs: LogRef[], prefix: string, cut = 0): TreeNode<string>[] => {
    const root: TreeNode<string>[] = [];
    const folders = new Map<string, TreeNode<string>>();
    for (const ref of refs) {
      const parts = ref.name.slice(cut).split('/');
      let siblings = root;
      let path = '';
      for (const part of parts.slice(0, -1)) {
        path = `${path}${part}/`;
        let folder = folders.get(path);
        if (!folder) {
          folder = { key: `dir:${prefix}:${path}`, label: part, icon: 'folder', children: [] };
          folders.set(path, folder);
          siblings.push(folder);
        }
        siblings = folder.children;
      }
      siblings.push(leaf(ref, parts[parts.length - 1]));
    }
    // The order of BranchTreeNodeComparator: the current branch, favorites, folders with favorites, folders,
    // the other branches.
    const isFavorite = (node: TreeNode<string>): boolean => node.className?.includes('ref-favorite') === true;
    const hasFavorite = (node: TreeNode<string>): boolean =>
      node.children.some((child) => isFavorite(child) || hasFavorite(child));
    const weight = (node: TreeNode<string>): number =>
      node.className?.startsWith('ref-current') === true
        ? 0
        : isFavorite(node)
          ? 1
          : node.children.length > 0
            ? hasFavorite(node)
              ? 2
              : 3
            : 4;
    const order = (nodes: TreeNode<string>[]): TreeNode<string>[] => {
      nodes.forEach((node) => order(node.children));
      return nodes.sort((a, b) => weight(a) - weight(b));
    };
    return order(root);
  };

  const nodes: TreeNode<string>[] = [];
  if (init.repositories.length > 0 && Strings.logHeadCurrentBranch.toLowerCase().includes(query)) {
    nodes.push({ key: 'HEAD', label: Strings.logHeadCurrentBranch, data: 'HEAD', children: [] });
  }
  const local = ofKind('local');
  if (local.length > 0) {
    nodes.push({ key: 'group:local', label: Strings.logLocal, children: grouped(local, 'local') });
  }
  const byRemote = new Map<string, LogRef[]>();
  for (const ref of ofKind('remote')) {
    const remote = ref.name.slice(0, ref.name.indexOf('/'));
    byRemote.set(remote, [...(byRemote.get(remote) ?? []), ref]);
  }
  if (byRemote.size > 0) {
    nodes.push({
      key: 'group:remote',
      label: Strings.logRemote,
      children: [...byRemote].map(([remote, refs]) => ({
        key: `remote:${remote}`,
        label: remote,
        icon: 'folder',
        children: grouped(refs, `remote:${remote}`, remote.length + 1),
      })),
    });
  }
  const tags = ofKind('tag');
  if (tags.length > 0) {
    nodes.push({ key: 'group:tags', label: Strings.logTags, children: grouped(tags, 'tags') });
  }
  return nodes;
}

function renderBranchTree(): void {
  branchTree.expandAll = branchSearch.value.trim() !== '';
  branchTree.selectedKey = filters.branch === '' ? undefined : filters.branch;
  branchTree.setNodes(branchNodes());
}

branchSearch.addEventListener('input', renderBranchTree);

byId('branchNew', HTMLButtonElement).addEventListener('click', () => {
  vscode.postMessage({ type: 'branchAction', action: 'newBranch' });
});
byId('branchFavorite', HTMLButtonElement).addEventListener('click', () => {
  const ref = branchTree.selectedKey ?? '';
  if (ref.startsWith('refs/heads/') || ref.startsWith('refs/remotes/')) {
    vscode.postMessage({ type: 'branchAction', action: 'favorite', ref });
  }
});
byId('branchFetch', HTMLButtonElement).addEventListener('click', () => {
  vscode.postMessage({ type: 'branchAction', action: 'fetch' });
});
byId('branchActions', HTMLButtonElement).addEventListener('click', () => {
  // Only branches and tags have actions, not HEAD or the group nodes.
  const ref = branchTree.selectedKey?.startsWith('refs/') ? branchTree.selectedKey : filters.branch;
  if (ref.startsWith('refs/')) {
    vscode.postMessage({ type: 'branchAction', action: 'actions', ref });
  }
});
byId('branchExpandAll', HTMLButtonElement).addEventListener('click', () => {
  branchTree.setAllCollapsed(false);
});
byId('branchCollapseAll', HTMLButtonElement).addEventListener('click', () => {
  branchTree.setAllCollapsed(true);
});

// ---------------------------------------------------------------------------------------------
// Filters

function setFilters(change: Partial<LogFilters>, preset?: DatePreset): void {
  filters = { ...filters, ...change };
  if ('since' in change || 'until' in change || preset) {
    datePreset = preset;
  }
  applyFilters();
}

interface FilterControl {
  id: string;
  name: string;
  /** Text of the active filter, empty if the filter is not set. */
  value: () => string;
  clear: () => void;
  open: (anchor: HTMLElement) => void;
}

const filterControls: FilterControl[] = [
  {
    id: 'branchFilter',
    name: Strings.logBranchFilter,
    value: () => parseRefName(filters.branch)?.name ?? '',
    clear: () => {
      setFilters({ branch: '' });
    },
    open: (anchor) => {
      openPopup(
        anchor,
        branchPopup(init.refs, (branch) => {
          setFilters({ branch });
        }),
      );
    },
  },
  {
    id: 'userFilter',
    name: Strings.logUserFilter,
    value: () => (filters.user !== '' && filters.user === init.me ? Strings.logUserMe : filters.user),
    clear: () => {
      setFilters({ user: '' });
    },
    open: (anchor) => {
      openPopup(
        anchor,
        userPopup(init.me, filters.user, (user) => {
          setFilters({ user });
        }),
      );
    },
  },
  {
    id: 'dateFilter',
    name: Strings.logDateFilter,
    value: () =>
      datePreset === 'day'
        ? Strings.logDateLastDay
        : datePreset === 'week'
          ? Strings.logDateLastWeek
          : filters.since === undefined && filters.until === undefined
            ? ''
            : dateRange(
                filters.since === undefined ? undefined : dateFormat.format(filters.since),
                filters.until === undefined ? undefined : dateFormat.format(filters.until),
              ),
    clear: () => {
      setFilters({ since: undefined, until: undefined });
    },
    open: (anchor) => {
      const current = { since: filters.since, until: filters.until, preset: datePreset };
      openPopup(
        anchor,
        datePopup(current, ({ since, until, preset }) => {
          setFilters({ since, until }, preset);
        }),
      );
    },
  },
  {
    id: 'pathsFilter',
    name: Strings.logPathsFilter,
    value: () => filters.paths.map(displayPath).join(', '),
    clear: () => {
      setFilters({ paths: [], follow: false });
    },
    open: () => {
      vscode.postMessage({ type: 'pickPaths' });
    },
  },
  {
    // The roots of the original's paths filter: which repositories the log shows.
    id: 'rootFilter',
    name: Strings.logRootFilter,
    value: () =>
      (filters.roots ?? [])
        .map((root) => init.repositories.find((repository) => repository.root === root)?.name ?? root)
        .join(', '),
    clear: () => {
      setFilters({ roots: [] });
    },
    open: (anchor) => {
      openPopup(
        anchor,
        init.repositories.map((repository) =>
          popupItem(
            repository.name,
            () => {
              setFilters({ roots: [repository.root] });
            },
            codicon('repo'),
          ),
        ),
      );
    },
  },
];

function updateFilterButtons(): void {
  for (const control of filterControls) {
    const root = byId(control.id, HTMLSpanElement);
    const value = control.value();
    root.classList.toggle('active', value !== '');
    const label = root.querySelector('.filter-label');
    if (label) {
      label.textContent = value === '' ? control.name : `${control.name}: ${value}`;
    }
    const clear = root.querySelector<HTMLElement>('.filter-clear');
    if (clear) {
      clear.hidden = value === '';
    }
    root.title = value;
  }
  smartSortButton.classList.toggle('active', topoOrder);
  regexButton.classList.toggle('active', filters.regex);
  matchCaseButton.classList.toggle('active', filters.matchCase);
}

for (const control of filterControls) {
  const root = byId(control.id, HTMLSpanElement);
  root.querySelector('.filter-button')?.addEventListener('click', () => {
    if (!isPopupOpen()) {
      control.open(root);
    } else {
      closePopup();
    }
  });
  root.querySelector('.filter-clear')?.addEventListener('click', () => {
    closePopup();
    control.clear();
  });
}

closePopupWhenLeft('.filter, #columnsButton');

function applyText(): void {
  clearTimeout(textTimer);
  if (textInput.value !== filters.text) {
    setFilters({ text: textInput.value });
  }
}

textInput.value = filters.text;
textInput.addEventListener('input', () => {
  clearTimeout(textTimer);
  textTimer = window.setTimeout(applyText, 400);
});
textInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    applyText();
    list.focus();
  }
});

function toggleTextOption(option: 'regex' | 'matchCase'): void {
  filters = { ...filters, [option]: !filters[option] };
  if (filters.text === '') {
    // Without a text the option changes nothing that is shown.
    persist();
    updateFilterButtons();
  } else {
    applyFilters();
  }
}

regexButton.addEventListener('click', () => {
  toggleTextOption('regex');
});
matchCaseButton.addEventListener('click', () => {
  toggleTextOption('matchCase');
});
byId('refresh', HTMLButtonElement).addEventListener('click', () => {
  vscode.postMessage({ type: 'refresh' });
});
smartSortButton.addEventListener('click', () => {
  topoOrder = !topoOrder;
  applyFilters();
});
byId('goToRef', HTMLButtonElement).addEventListener('click', () => {
  vscode.postMessage({ type: 'goToRef' });
});

// ---------------------------------------------------------------------------------------------
// Layout

const viewLayout = initLayout(list, saved, persist);

// ---------------------------------------------------------------------------------------------
// Messages

window.addEventListener('message', (event: MessageEvent<LogToWebview>) => {
  const message = event.data;
  switch (message.type) {
    case 'init':
      init = message.init;
      upstreams = new Map(
        init.refs.flatMap((ref) => (ref.upstream === undefined ? [] : [[ref.name, ref.upstream] as const])),
      );
      // A branch filter on a branch that is gone would show nothing.
      if (filters.branch !== 'HEAD' && !init.refs.some((ref) => fullRefName(ref) === filters.branch)) {
        filters = { ...filters, branch: '' };
      }
      // The same holds for a repository that is not shown any more.
      filters = {
        ...filters,
        roots: (filters.roots ?? []).filter((root) => init.repositories.some((repository) => repository.root === root)),
      };
      byId('rootFilter', HTMLSpanElement).hidden = init.repositories.length < 2;
      containingBranches.clear();
      renderBranchTree();
      updateFilterButtons();
      reload();
      showDetails();
      break;
    case 'commits':
      if (message.request === request) {
        onCommits(message.first, message.commits, message.next);
      }
      break;
    case 'details':
      detailsCache.set(message.details.hash, message.details);
      if (message.details.hash === selectedHash) {
        renderDetails();
      }
      break;
    case 'combinedFiles':
      combinedFiles.set(message.key, message.files);
      if (selectedInRepository().join(',') === message.key) {
        renderDetails();
      }
      break;
    case 'cherryPicked':
      if (message.request === request) {
        for (const hash of message.hashes) {
          cherryPicked.add(hash);
        }
        renderRows(true);
      }
      break;
    case 'containingBranches':
      containingBranches.set(message.hash, message.branches);
      if (message.hash === selectedHash) {
        renderDetails();
      }
      break;
    case 'error':
      if (message.request === undefined || message.request === request) {
        loading = false;
        errorMessage = message.message;
        updateStatus();
      }
      break;
    case 'paths':
      setFilters({ paths: message.paths, follow: false });
      break;
    case 'goTo':
      pendingSelect = message.hash;
      resolvePendingSelect();
      renderRows(true);
      list.focus();
      break;
    case 'select':
    case 'history':
      pendingSelect = message.type === 'select' ? message.hash : undefined;
      textInput.value = '';
      datePreset = undefined;
      filters =
        message.type === 'select'
          ? { ...EMPTY_FILTERS }
          : message.path === undefined
            ? // The history of the repository root: no paths, only that repository.
              { ...EMPTY_FILTERS, branch: 'HEAD', roots: message.root === undefined ? [] : [message.root] }
            : { ...EMPTY_FILTERS, branch: 'HEAD', paths: [message.path], follow: message.follow };
      applyFilters();
      list.focus();
      break;
  }
});

updateFilterButtons();
updateStatus();
vscode.postMessage({ type: 'ready' });
