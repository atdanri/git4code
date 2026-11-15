import {
  blockAt,
  diffRows,
  inlineChange,
  type Block,
  type DiffRow,
  type SelectionHistoryFromWebview,
  type SelectionHistoryToWebview,
  type SelectionRevision,
} from '../../shared/selectionHistory';
import { differenceCount, revisionTitle } from '../../strings';
import { byId, element } from '../dom';

interface VsCodeApi {
  postMessage(message: SelectionHistoryFromWebview): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

const diffElement = byId('diff', HTMLDivElement);
const leftTitle = byId('leftTitle', HTMLSpanElement);
const rightTitle = byId('rightTitle', HTMLSpanElement);
const countElement = byId('count', HTMLSpanElement);
const changesOnly = byId('changesOnly', HTMLInputElement);
const tableWrapper = byId('tableWrapper', HTMLDivElement);
const tableBody = byId('revisions', HTMLTableSectionElement);
const messageElement = byId('message', HTMLDivElement);
const sideBySideButton = byId('sideBySide', HTMLButtonElement);
const unifiedButton = byId('unified', HTMLButtonElement);

/** All revisions of the file, newest first. */
let revisions: SelectionRevision[] = [];
/** Indexes into `revisions` of the rows shown in the table. */
let visible: number[] = [];
/** Selected rows as positions in `visible`. */
const selected = new Set<number>();
let anchor = 0;
let cursor = 0;
let sideBySide = true;
/** First row element of each difference in the diff view. */
let differences: HTMLElement[] = [];
let currentDifference = -1;

const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** A line of code with the changed part marked. */
function codeCell(className: string, text: string | undefined, range?: [number, number]): HTMLElement {
  const cell = element('div', className);
  if (text === undefined) {
    cell.classList.add('filler');
  } else if (range && range[1] > range[0]) {
    cell.append(
      text.slice(0, range[0]),
      element('span', 'inline', text.slice(range[0], range[1])),
      text.slice(range[1]),
    );
  } else {
    cell.textContent = text;
  }
  return cell;
}

function lineNumber(block: Block, index: number | undefined): HTMLElement {
  return element('div', 'number', index === undefined ? '' : String(block.start + index));
}

function renderDiff(left: Block, right: Block): void {
  const rows = diffRows(left.lines, right.lines);
  const fragment = document.createDocumentFragment();
  differences = [];
  let previousKind: DiffRow['kind'] = 'equal';

  const add = (kind: DiffRow['kind'], cells: HTMLElement[]): void => {
    const row = element('div', `row ${kind}`);
    row.append(...cells);
    if (kind !== 'equal' && previousKind === 'equal') {
      differences.push(row);
    }
    previousKind = kind;
    fragment.append(row);
  };

  for (const row of rows) {
    const leftText = row.left === undefined ? undefined : left.lines[row.left];
    const rightText = row.right === undefined ? undefined : right.lines[row.right];
    const inline =
      row.kind === 'changed' && leftText !== undefined && rightText !== undefined
        ? inlineChange(leftText, rightText)
        : undefined;
    if (sideBySide) {
      add(row.kind, [
        codeCell('code left', leftText, inline?.left),
        lineNumber(left, row.left),
        lineNumber(right, row.right),
        codeCell('code right', rightText, inline?.right),
      ]);
    } else if (row.kind === 'equal') {
      add('equal', [lineNumber(left, row.left), lineNumber(right, row.right), codeCell('code', rightText)]);
    } else {
      // Unified: the old line above the new one.
      if (leftText !== undefined) {
        add('removed', [
          lineNumber(left, row.left),
          lineNumber(right, undefined),
          codeCell('code', leftText, inline?.left),
        ]);
      }
      if (rightText !== undefined) {
        add('added', [
          lineNumber(left, undefined),
          lineNumber(right, row.right),
          codeCell('code', rightText, inline?.right),
        ]);
      }
    }
  }

  diffElement.classList.toggle('side-by-side', sideBySide);
  diffElement.classList.toggle('unified', !sideBySide);
  diffElement.replaceChildren(fragment);
  countElement.textContent = differenceCount(differences.length);
  currentDifference = -1;
}

/**
 * The two revisions to compare, as indexes into `revisions`: [older, newer]. `revisions.length` means "before the
 * first".
 */
function comparedRevisions(): [number, number] | undefined {
  const positions = [...selected].sort((a, b) => a - b);
  const first = positions[0];
  const last = positions[positions.length - 1];
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const newer = visible[first];
  if (newer === undefined) {
    return undefined;
  }
  // One row: compare with the next older row. Several rows: compare the newest with the oldest selected.
  const older = first === last ? visible[first + 1] : visible[last];
  return [older ?? revisions.length, newer];
}

function title(index: number): string {
  const revision = revisions[index];
  return revision ? revisionTitle(revision.hash || revision.version) : '';
}

function updateDetails(): void {
  for (const [position, row] of Array.from(tableBody.children).entries()) {
    row.classList.toggle('selected', selected.has(position));
    row.setAttribute('aria-selected', String(selected.has(position)));
  }
  const compared = comparedRevisions();
  if (!compared) {
    diffElement.replaceChildren();
    leftTitle.textContent = '';
    rightTitle.textContent = '';
    countElement.textContent = '';
    messageElement.textContent = '';
    return;
  }
  const [older, newer] = compared;
  leftTitle.textContent = title(older);
  rightTitle.textContent = title(newer);
  renderDiff(blockAt(revisions, older), blockAt(revisions, newer));
  messageElement.textContent = revisions[visible[cursor] ?? newer]?.message ?? '';
}

function renderTable(): void {
  visible = revisions.flatMap((revision, index) => (!changesOnly.checked || revision.block ? [index] : []));
  tableBody.replaceChildren(
    ...visible.map((index, position) => {
      const revision = revisions[index];
      const row = element('tr');
      row.dataset.position = String(position);
      row.append(
        element('td', 'version', revision?.version),
        element(
          'td',
          undefined,
          revision?.timestamp === undefined ? '' : dateFormat.format(revision.timestamp * 1000).replace(',', ''),
        ),
        element('td', undefined, revision?.author),
        element('td', 'subject', revision?.subject),
      );
      return row;
    }),
  );
  selected.clear();
  if (visible.length > 0) {
    selected.add(0);
  }
  anchor = 0;
  cursor = 0;
  updateDetails();
}

function select(position: number, mode: 'single' | 'toggle' | 'range'): void {
  if (position < 0 || position >= visible.length) {
    return;
  }
  cursor = position;
  if (mode === 'range') {
    selected.clear();
    for (let p = Math.min(anchor, position); p <= Math.max(anchor, position); p++) {
      selected.add(p);
    }
  } else {
    if (mode === 'toggle') {
      if (!selected.delete(position) || selected.size === 0) {
        selected.add(position);
      }
    } else {
      selected.clear();
      selected.add(position);
    }
    anchor = position;
  }
  updateDetails();
  tableBody.children[position]?.scrollIntoView({ block: 'nearest' });
}

function goToDifference(step: number): void {
  if (differences.length === 0) {
    return;
  }
  currentDifference = Math.max(0, Math.min(differences.length - 1, currentDifference + step));
  differences[currentDifference]?.scrollIntoView({ block: 'center' });
}

function setViewer(value: boolean): void {
  sideBySide = value;
  sideBySideButton.classList.toggle('active', sideBySide);
  unifiedButton.classList.toggle('active', !sideBySide);
  updateDetails();
}

tableBody.addEventListener('mousedown', (event) => {
  const row = event.target instanceof Element ? event.target.closest('tr') : null;
  if (row?.dataset.position !== undefined) {
    select(
      Number(row.dataset.position),
      event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'single',
    );
  }
});

tableWrapper.addEventListener('keydown', (event) => {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (step !== 0) {
    event.preventDefault();
    select(cursor + step, event.shiftKey ? 'range' : 'single');
  }
});

changesOnly.addEventListener('change', renderTable);
byId('previous', HTMLButtonElement).addEventListener('click', () => {
  goToDifference(-1);
});
byId('next', HTMLButtonElement).addEventListener('click', () => {
  goToDifference(1);
});
sideBySideButton.addEventListener('click', () => {
  setViewer(true);
});
unifiedButton.addEventListener('click', () => {
  setViewer(false);
});

window.addEventListener('message', (event: MessageEvent<SelectionHistoryToWebview>) => {
  revisions = event.data.data.revisions;
  renderTable();
  tableWrapper.focus();
});

setViewer(true);
vscode.postMessage({ type: 'ready' });
