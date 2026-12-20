import { shortHash } from '../../shared/hash';
import type { CommitFile } from '../../shared/logProtocol';
import type { PushCommit, PushFromWebview, PushState, PushToWebview } from '../../shared/pushProtocol';
import { PushStrings } from '../../strings';
import { byId, element } from '../dom';
import { fileNodes } from '../log/fileNodes';
import { TreeView } from '../log/treeView';

interface VsCodeApi {
  postMessage(message: PushFromWebview): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

const branchLabel = byId('branch', HTMLSpanElement);
const remoteSelect = byId('remote', HTMLSelectElement);
const targetInput = byId('target', HTMLInputElement);
const newMarker = byId('new', HTMLSpanElement);
const countLabel = byId('count', HTMLSpanElement);
const commitList = byId('commits', HTMLDivElement);
const fileList = byId('files', HTMLDivElement);
const tagsInput = byId('tags', HTMLInputElement);
const tagModeSelect = byId('tagMode', HTMLSelectElement);
const pushButton = byId('push', HTMLButtonElement);
const pushMenuButton = byId('pushMenu', HTMLButtonElement);
const pushOptions = byId('pushOptions', HTMLDivElement);
const forceButton = byId('force', HTMLButtonElement);
const cancelButton = byId('cancel', HTMLButtonElement);

const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

let state: PushState | undefined;
let selected = 0;
let busy = false;
let targetTimer: number | undefined;
const filesByCommit = new Map<string, CommitFile[]>();

function selectedCommit(): PushCommit | undefined {
  return state?.commits[selected];
}

/** The changes of the selected commit as the changes browser of the original shows them: a tree below the root. */
const filesTree = new TreeView<CommitFile>(
  fileList,
  new Set(),
  {
    open: (node) => {
      const commit = selectedCommit();
      if (commit && node.data) {
        vscode.postMessage({ type: 'showDiff', hash: commit.hash, file: node.data });
      }
    },
  },
  PushStrings.noDifferences,
);

function renderFiles(): void {
  const commit = selectedCommit();
  const files = commit ? filesByCommit.get(commit.hash) : undefined;
  if (!commit || !files) {
    filesTree.setNodes([]);
    fileList.replaceChildren(element('div', 'empty', commit ? PushStrings.loading : ''));
    return;
  }
  filesTree.setNodes(fileNodes(files, state?.repository));
}

function renderCommits(): void {
  const commits = state?.commits ?? [];
  selected = Math.min(selected, Math.max(0, commits.length - 1));
  if (commits.length === 0) {
    commitList.replaceChildren(element('div', 'empty', PushStrings.nothingToPush));
  } else {
    commitList.replaceChildren(
      ...commits.map((commit, index) => {
        const row = element('div', `row${index === selected ? ' selected' : ''}`);
        row.dataset.index = String(index);
        // CommitNode: only the subject; hash, date and author are in the tooltip.
        row.append(element('span', 'name', commit.subject));
        row.title = PushStrings.commitTooltip(
          shortHash(commit.hash),
          dateFormat.format(commit.time * 1000).replace(',', ''),
          commit.author,
          commit.subject,
        );
        return row;
      }),
    );
  }
  const commit = selectedCommit();
  if (commit && !filesByCommit.has(commit.hash)) {
    vscode.postMessage({ type: 'files', hash: commit.hash });
  }
  renderFiles();
}

function updateButtons(): void {
  const valid = state !== undefined && targetInput.value.trim() !== '';
  // Tags can be pushed without commits; otherwise there has to be something to send.
  const anything = (state?.commits.length ?? 0) > 0 || (state?.isNew ?? false) || tagsInput.checked;
  pushButton.disabled = busy || !valid || !anything;
  // Force Push is an option of the Push button (ComplexPushAction), in the menu of its arrow.
  pushMenuButton.disabled = busy || !valid;
  forceButton.disabled = pushMenuButton.disabled;
  if (pushMenuButton.disabled) {
    showPushOptions(false);
  }
  cancelButton.disabled = busy;
}

function render(): void {
  if (!state) {
    return;
  }
  branchLabel.textContent = state.branch;
  remoteSelect.replaceChildren(
    ...state.remotes.map((remote) => {
      const option = element('option', undefined, remote);
      option.value = remote;
      return option;
    }),
  );
  remoteSelect.value = state.remote;
  remoteSelect.disabled = state.remotes.length < 2;
  // Not while the user is typing: the answer to an earlier keystroke must not overwrite the input.
  if (document.activeElement !== targetInput) {
    targetInput.value = state.target;
  }
  newMarker.hidden = !state.isNew;
  countLabel.textContent = PushStrings.commitCount(state.commits.length, state.more);
  renderCommits();
  updateButtons();
}

function sendTarget(): void {
  clearTimeout(targetTimer);
  vscode.postMessage({ type: 'target', remote: remoteSelect.value, target: targetInput.value });
}

function select(list: HTMLElement, index: number, apply: (index: number) => void): void {
  apply(index);
  list.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
}

function listNavigation(
  list: HTMLElement,
  count: () => number,
  current: () => number,
  apply: (index: number) => void,
): void {
  list.addEventListener('mousedown', (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.row') : null;
    if (row?.dataset.index !== undefined) {
      select(list, Number(row.dataset.index), apply);
    }
  });
  list.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      event.preventDefault();
      select(list, Math.max(0, Math.min(count() - 1, current() + step)), apply);
    }
  });
}

listNavigation(
  commitList,
  () => state?.commits.length ?? 0,
  () => selected,
  (index) => {
    if (index !== selected) {
      filesTree.selectedKey = undefined;
    }
    selected = index;
    renderCommits();
  },
);

remoteSelect.addEventListener('change', sendTarget);
targetInput.addEventListener('input', () => {
  clearTimeout(targetTimer);
  targetTimer = window.setTimeout(sendTarget, 400);
  updateButtons();
});
tagsInput.addEventListener('change', () => {
  tagModeSelect.disabled = !tagsInput.checked;
  updateButtons();
});

function push(force: boolean): void {
  clearTimeout(targetTimer);
  vscode.postMessage({
    type: 'push',
    remote: remoteSelect.value,
    target: targetInput.value,
    force,
    tags: tagsInput.checked ? (tagModeSelect.value === 'follow' ? 'follow' : 'all') : false,
  });
}

let pushOptionsShown = false;

function showPushOptions(show: boolean): void {
  pushOptionsShown = show;
  pushOptions.hidden = !show;
  pushMenuButton.setAttribute('aria-expanded', String(show));
  if (show) {
    forceButton.focus();
  }
}

pushButton.addEventListener('click', () => {
  push(false);
});
pushMenuButton.addEventListener('click', () => {
  showPushOptions(!pushOptionsShown);
});
forceButton.addEventListener('click', () => {
  showPushOptions(false);
  push(true);
});
cancelButton.addEventListener('click', () => {
  vscode.postMessage({ type: 'cancel' });
});
document.addEventListener('mousedown', (event) => {
  if (pushOptionsShown && !(event.target instanceof Node && pushMenuButton.parentElement?.contains(event.target))) {
    showPushOptions(false);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && pushOptionsShown) {
    // Escape closes the menu of the Push button first, then the dialog.
    showPushOptions(false);
    pushMenuButton.focus();
  } else if (event.key === 'Escape') {
    vscode.postMessage({ type: 'cancel' });
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !pushButton.disabled) {
    push(false);
  }
});

window.addEventListener('message', (event: MessageEvent<PushToWebview>) => {
  const message = event.data;
  switch (message.type) {
    case 'state':
      state = message.state;
      render();
      break;
    case 'files':
      filesByCommit.set(message.hash, message.files);
      if (selectedCommit()?.hash === message.hash) {
        renderFiles();
      }
      break;
    case 'busy':
      busy = message.busy;
      updateButtons();
      break;
  }
});

updateButtons();
vscode.postMessage({ type: 'ready' });
