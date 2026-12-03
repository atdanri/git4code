import { buildTree, leaves, type TreeNode } from '../../shared/changeTree';
import type { CommitViewState, FromWebview, ToWebview } from '../../shared/commitProtocol';
import { fileCount, Strings } from '../../strings';
import { byId } from '../dom';

interface PersistedState {
  message: string;
  amend: boolean;
  groupByDirectory: boolean;
  collapsed: string[];
  checked: string[];
}

interface VsCodeApi {
  postMessage(message: FromWebview): void;
  getState(): Partial<PersistedState> | undefined;
  setState(state: PersistedState): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

interface Row {
  node: TreeNode;
  depth: number;
  /** Ids of all files at or below this row. */
  ids: string[];
}

const ROOT_CHANGES = 'root:changes';
const ROOT_UNVERSIONED = 'root:unversioned';

const vscode = acquireVsCodeApi();
const saved = vscode.getState() ?? {};

const tree = byId('tree', HTMLDivElement);
const messageInput = byId('message', HTMLTextAreaElement);
const amendInput = byId('amend', HTMLInputElement);
const errorLine = byId('error', HTMLDivElement);
const commitButton = byId('commit', HTMLButtonElement);
const commitAndPushButton = byId('commitAndPush', HTMLButtonElement);
const groupByButton = byId('groupBy', HTMLButtonElement);
const button = (id: string): HTMLButtonElement => byId(id, HTMLButtonElement);

let state: CommitViewState = { repositories: [], changes: [], unversioned: [] };
let rows: Row[] = [];
let groupByDirectory = saved.groupByDirectory ?? true;
const checked = new Set(saved.checked ?? []);
const collapsed = new Set(saved.collapsed ?? []);
/** Keys of the selected rows (files and directories). */
const selected = new Set<string>();
/** Start of a Shift range. */
let anchor: string | undefined;
/** The row keyboard navigation continues from. */
let cursor: string | undefined;
let messageBeforeAmend = '';

messageInput.value = saved.message ?? '';
amendInput.checked = saved.amend ?? false;

function persist(): void {
  vscode.setState({
    message: messageInput.value,
    amend: amendInput.checked,
    groupByDirectory,
    collapsed: [...collapsed],
    checked: [...checked],
  });
}

function roots(): TreeNode[] {
  const repoNames =
    state.repositories.length > 1 ? new Map(state.repositories.map((r) => [r.root, r.name])) : undefined;
  const result: TreeNode[] = [];
  if (state.changes.length > 0) {
    result.push({
      key: ROOT_CHANGES,
      label: Strings.changes,
      description: fileCount(state.changes.length),
      children: buildTree(state.changes, { groupByDirectory, repoNames, keyPrefix: 'c' }),
    });
  }
  if (state.unversioned.length > 0) {
    result.push({
      key: ROOT_UNVERSIONED,
      label: Strings.unversionedFiles,
      description: fileCount(state.unversioned.length),
      children: buildTree(state.unversioned, { groupByDirectory, repoNames, keyPrefix: 'u' }),
    });
  }
  return result;
}

function flatten(nodes: readonly TreeNode[], depth: number, out: Row[]): Row[] {
  for (const node of nodes) {
    out.push({ node, depth, ids: leaves(node).map((item) => item.id) });
    if (!collapsed.has(node.key)) {
      flatten(node.children, depth + 1, out);
    }
  }
  return out;
}

function selectedIds(): string[] {
  return [...new Set(rows.filter((row) => selected.has(row.node.key)).flatMap((row) => row.ids))];
}

function span(className: string, text?: string): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = className;
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

function renderRow(row: Row): HTMLElement {
  const { node, depth, ids } = row;
  const element = document.createElement('div');
  element.className = 'row';
  element.dataset.key = node.key;
  element.style.paddingLeft = `${4 + depth * 16}px`;
  element.setAttribute('role', 'treeitem');

  if (node.item) {
    element.append(span('twistie'));
  } else {
    const open = !collapsed.has(node.key);
    element.append(span(`twistie codicon codicon-chevron-${open ? 'down' : 'right'}`));
    element.setAttribute('aria-expanded', String(open));
  }

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.tabIndex = -1;
  const checkedCount = ids.filter((id) => checked.has(id)).length;
  checkbox.checked = checkedCount > 0 && checkedCount === ids.length;
  checkbox.indeterminate = checkedCount > 0 && checkedCount < ids.length;
  element.append(checkbox);

  element.append(span(node.item ? `label kind-${node.item.kind}` : 'label', node.label));
  if (node.description) {
    element.append(span('description', node.description));
  }
  if (node.item) {
    element.title = node.item.originalPath ? `${node.item.originalPath} → ${node.item.path}` : node.item.path;
  }
  return element;
}

/** Applies the selection to the existing rows without rebuilding them (keeps double-click working). */
function updateSelection(): void {
  const selection = selectedIds();
  for (const [index, element] of Array.from(tree.children).entries()) {
    const row = rows[index];
    if (!(element instanceof HTMLElement) || !row) {
      continue;
    }
    const isSelected = selected.has(row.node.key);
    element.classList.toggle('selected', isSelected);
    element.setAttribute('aria-selected', String(isSelected));
    // Read by VS Code when it opens the context menu (webview/context).
    element.dataset.vscodeContext = JSON.stringify({
      webviewSection: 'change',
      changeIds: isSelected ? selection : row.ids,
      preventDefaultContextMenuItems: true,
    });
  }
}

function render(): void {
  rows = flatten(roots(), 0, []);
  const keys = new Set(rows.map((row) => row.node.key));
  for (const key of selected) {
    if (!keys.has(key)) {
      selected.delete(key);
    }
  }
  if (rows.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = Strings.noChangesDetected;
    tree.replaceChildren(empty);
  } else {
    tree.replaceChildren(...rows.map(renderRow));
    updateSelection();
  }
  groupByButton.classList.toggle('active', groupByDirectory);
  persist();
}

function rowOf(target: EventTarget | null): Row | undefined {
  const element = target instanceof Element ? target.closest<HTMLElement>('.row') : null;
  return rows.find((row) => row.node.key === element?.dataset.key);
}

function select(key: string, mode: 'single' | 'toggle' | 'range'): void {
  cursor = key;
  if (mode === 'range' && anchor !== undefined) {
    const from = rows.findIndex((row) => row.node.key === anchor);
    const to = rows.findIndex((row) => row.node.key === key);
    if (from >= 0 && to >= 0) {
      selected.clear();
      for (const row of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) {
        selected.add(row.node.key);
      }
      updateSelection();
      return;
    }
  }
  if (mode === 'toggle') {
    if (!selected.delete(key)) {
      selected.add(key);
    }
  } else {
    selected.clear();
    selected.add(key);
  }
  anchor = key;
  updateSelection();
}

function toggleCollapsed(key: string, collapse = !collapsed.has(key)): void {
  if (collapse) {
    collapsed.add(key);
  } else {
    collapsed.delete(key);
  }
  render();
}

function setChecked(ids: readonly string[], value: boolean): void {
  for (const id of ids) {
    if (value) {
      checked.add(id);
    } else {
      checked.delete(id);
    }
  }
  render();
}

function showError(text: string | undefined): void {
  errorLine.hidden = text === undefined;
  errorLine.textContent = text ?? '';
}

/** The included changes that the view still shows. */
function checkedIds(): string[] {
  const existing = new Set([...state.changes, ...state.unversioned].map((item) => item.id));
  return [...checked].filter((id) => existing.has(id));
}

function commit(push: boolean): void {
  const ids = checkedIds();
  const message = messageInput.value.trim();
  const noFiles = ids.length === 0 && !amendInput.checked;
  if (noFiles || message === '') {
    showError(
      noFiles && message === ''
        ? Strings.errorNoChangesNoMessage
        : noFiles
          ? Strings.errorNoChanges
          : Strings.errorNoMessage,
    );
    return;
  }
  showError(undefined);
  vscode.postMessage({ type: 'commit', ids, message, amend: amendInput.checked, push });
}

tree.addEventListener('mousedown', (event) => {
  const row = rowOf(event.target);
  const target = event.target as Element;
  if (!row || target.matches('input, .codicon')) {
    return;
  }
  if (event.button === 2) {
    if (!selected.has(row.node.key)) {
      select(row.node.key, 'single');
    }
    return;
  }
  select(row.node.key, event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'single');
});

tree.addEventListener('click', (event) => {
  const row = rowOf(event.target);
  if (row && (event.target as Element).matches('.twistie.codicon')) {
    toggleCollapsed(row.node.key);
  }
});

tree.addEventListener('change', (event) => {
  const row = rowOf(event.target);
  if (row && event.target instanceof HTMLInputElement) {
    setChecked(row.ids, event.target.checked);
  }
});

tree.addEventListener('dblclick', (event) => {
  const row = rowOf(event.target);
  if (!row || (event.target as Element).matches('input, .codicon')) {
    return;
  }
  if (row.node.item) {
    vscode.postMessage({ type: 'showDiff', ids: row.ids });
  } else {
    toggleCollapsed(row.node.key);
  }
});

tree.addEventListener('keydown', (event) => {
  const index = rows.findIndex((row) => row.node.key === cursor);
  const current = rows[index];
  const move = (to: number): void => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
    if (next) {
      select(next.node.key, event.shiftKey ? 'range' : 'single');
      tree.children[rows.indexOf(next)]?.scrollIntoView({ block: 'nearest' });
    }
  };
  const ids = selectedIds();
  switch (event.key) {
    case 'ArrowDown':
      move(index + 1);
      break;
    case 'ArrowUp':
      move(index < 0 ? 0 : index - 1);
      break;
    case 'ArrowRight':
      if (current && !current.node.item) {
        toggleCollapsed(current.node.key, false);
      }
      break;
    case 'ArrowLeft':
      if (current && !current.node.item) {
        toggleCollapsed(current.node.key, true);
      }
      break;
    case ' ':
      if (ids.length > 0) {
        setChecked(ids, !ids.every((id) => checked.has(id)));
      }
      break;
    case 'Enter':
      vscode.postMessage({ type: 'showDiff', ids });
      break;
    case 'F4':
      vscode.postMessage({ type: 'jumpToSource', ids });
      break;
    case 'd':
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      vscode.postMessage({ type: 'showDiff', ids });
      break;
    default:
      return;
  }
  event.preventDefault();
});

button('refresh').addEventListener('click', () => {
  vscode.postMessage({ type: 'refresh' });
});
button('rollback').addEventListener('click', () => {
  // Like the original: without a selection, Rollback offers the files included into the commit.
  const ids = selectedIds();
  vscode.postMessage({ type: 'rollback', ids: ids.length > 0 ? ids : [...checked] });
});
button('showDiff').addEventListener('click', () => {
  vscode.postMessage({ type: 'showDiff', ids: selectedIds() });
});
groupByButton.addEventListener('click', () => {
  groupByDirectory = !groupByDirectory;
  render();
});
button('expandAll').addEventListener('click', () => {
  collapsed.clear();
  render();
});
button('collapseAll').addEventListener('click', () => {
  const collect = (nodes: readonly TreeNode[]): void => {
    for (const node of nodes) {
      if (!node.item) {
        collapsed.add(node.key);
        collect(node.children);
      }
    }
  };
  collect(roots());
  render();
});

button('messageHistory').addEventListener('click', () => {
  vscode.postMessage({ type: 'messageHistory' });
});

amendInput.addEventListener('change', () => {
  if (amendInput.checked) {
    messageBeforeAmend = messageInput.value;
  } else {
    messageInput.value = messageBeforeAmend;
  }
  showError(undefined);
  persist();
  vscode.postMessage({ type: 'amend', enabled: amendInput.checked, ids: checkedIds() });
});

messageInput.addEventListener('input', () => {
  showError(undefined);
  persist();
});
messageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    commit(event.altKey);
  }
});

commitButton.addEventListener('click', () => {
  commit(false);
});
commitAndPushButton.addEventListener('click', () => {
  commit(true);
});

window.addEventListener('message', (event: MessageEvent<ToWebview>) => {
  const message = event.data;
  switch (message.type) {
    case 'state': {
      state = message.state;
      const existing = new Set([...state.changes, ...state.unversioned].map((item) => item.id));
      for (const id of checked) {
        if (!existing.has(id)) {
          checked.delete(id);
        }
      }
      render();
      break;
    }
    case 'message':
      messageInput.value = message.text;
      persist();
      break;
    case 'committed':
      messageInput.value = '';
      messageBeforeAmend = '';
      amendInput.checked = false;
      checked.clear();
      showError(undefined);
      render();
      break;
    case 'busy':
      commitButton.disabled = message.busy;
      commitAndPushButton.disabled = message.busy;
      break;
    case 'check':
      checked.clear();
      for (const id of message.ids) {
        checked.add(id);
      }
      render();
      messageInput.focus();
      break;
    case 'checkAll':
      for (const item of state.changes) {
        checked.add(item.id);
      }
      render();
      messageInput.focus();
      break;
  }
});

render();
vscode.postMessage({ type: 'ready' });
