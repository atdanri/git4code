/** The adjustable layout of the log: widths of the panes and the columns of the commit table. */
import { Strings } from '../../strings';
import { byId, codicon, dragHorizontally } from '../dom';
import { closePopup, isPopupOpen, openPopup, popupItem } from './popup';

export type Column = 'author' | 'date' | 'hash';

export interface LayoutState {
  /** Columns that are hidden; the subject always shows. */
  hiddenColumns?: Column[];
  /** Widths of the columns in pixels, where the user changed them. */
  columnWidths?: Partial<Record<Column, number>>;
  branchesWidth?: number;
  detailsWidth?: number;
}

const COLUMNS: readonly { id: Column; label: string }[] = [
  { id: 'author', label: Strings.columnAuthor },
  { id: 'date', label: Strings.columnDate },
  { id: 'hash', label: Strings.logColumnHash },
];

/**
 * Sets up the splitters between the panes, the column menu and the resizing of the columns.
 * `changed` is called when the user changed the layout; `state()` of the result gives what to save.
 */
export function initLayout(list: HTMLElement, saved: LayoutState, changed: () => void): { state: () => LayoutState } {
  // The hash is hidden unless the user turns it on, as in the original.
  const hiddenColumns = new Set<Column>(saved.hiddenColumns ?? ['hash']);
  const columnWidths: Partial<Record<Column, number>> = { ...saved.columnWidths };
  const branchesPane = byId('branchesPane', HTMLDivElement);
  const detailsPane = byId('detailsPane', HTMLDivElement);

  const applyColumns = (): void => {
    for (const column of COLUMNS) {
      list.classList.toggle(`hide-${column.id}`, hiddenColumns.has(column.id));
      const width = columnWidths[column.id];
      if (width !== undefined) {
        list.style.setProperty(`--${column.id}-width`, `${width}px`);
      }
    }
  };

  const columnsButton = byId('columnsButton', HTMLButtonElement);
  columnsButton.addEventListener('click', () => {
    if (isPopupOpen()) {
      closePopup();
      return;
    }
    openPopup(
      columnsButton,
      COLUMNS.map((column) =>
        popupItem(
          column.label,
          () => {
            if (!hiddenColumns.delete(column.id)) {
              hiddenColumns.add(column.id);
            }
            applyColumns();
            changed();
          },
          codicon(hiddenColumns.has(column.id) ? 'blank' : 'check'),
        ),
      ),
    );
  });

  // A column is resized at its left edge: the columns are aligned to the right, so dragging left widens it.
  for (const handle of document.querySelectorAll<HTMLElement>('.col-resize')) {
    handle.addEventListener('mousedown', (event) => {
      const column = COLUMNS.find((candidate) => candidate.id === handle.dataset.column)?.id;
      const cell = handle.parentElement;
      if (!column || !cell) {
        return;
      }
      const startWidth = cell.offsetWidth;
      event.stopPropagation();
      dragHorizontally(
        event,
        (deltaX) => {
          columnWidths[column] = Math.max(40, Math.min(400, startWidth - deltaX));
          applyColumns();
        },
        changed,
      );
    });
  }

  // The splitters left and right of the commit table; data-direction tells which way widens the pane.
  for (const splitter of document.querySelectorAll<HTMLElement>('.splitter')) {
    splitter.addEventListener('mousedown', (event) => {
      const pane = byId(splitter.dataset.pane ?? '', HTMLDivElement);
      const direction = Number(splitter.dataset.direction);
      const startWidth = pane.offsetWidth;
      dragHorizontally(
        event,
        (deltaX) => {
          const width = startWidth + direction * deltaX;
          pane.style.width = `${Math.max(60, Math.min(window.innerWidth * 0.6, width))}px`;
        },
        changed,
      );
    });
  }

  for (const [pane, width] of [
    [branchesPane, saved.branchesWidth],
    [detailsPane, saved.detailsWidth],
  ] as const) {
    if (width !== undefined && width > 0) {
      pane.style.width = `${width}px`;
    }
  }
  applyColumns();

  return {
    state: () => ({
      hiddenColumns: [...hiddenColumns],
      columnWidths,
      branchesWidth: branchesPane.offsetWidth,
      detailsWidth: detailsPane.offsetWidth,
    }),
  };
}
