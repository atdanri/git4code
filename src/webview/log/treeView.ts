import { codicon, element } from '../dom';

export interface TreeNode<T> {
  key: string;
  label: string;
  icon?: string;
  /** Class of icon and label, for colors. */
  className?: string;
  description?: string;
  /** Short colored texts behind the label, e.g. the incoming and outgoing commits of a branch. */
  badges?: { text: string; className: string }[];
  data?: T;
  /** Context of the row for the context menu contributions of the extension (data-vscode-context). */
  context?: Record<string, unknown>;
  children: TreeNode<T>[];
}

export interface TreeHandlers<T> {
  /** A leaf was selected with the mouse. */
  select?: (node: TreeNode<T>) => void;
  /** A leaf was opened by double click or Enter. */
  open?: (node: TreeNode<T>) => void;
}

/** A tree of rows with keyboard navigation, as used for the branches and the changed files of the log. */
export class TreeView<T> {
  selectedKey: string | undefined;
  /** Shows all nodes expanded, e.g. while a search is active. */
  expandAll = false;
  private nodes: TreeNode<T>[] = [];
  /** The nodes in the order of the rows shown. */
  private visible: TreeNode<T>[] = [];

  constructor(
    private readonly root: HTMLElement,
    private readonly collapsed: Set<string>,
    private readonly handlers: TreeHandlers<T>,
    private readonly emptyText = '',
  ) {
    root.addEventListener('mousedown', (event) => {
      const node = this.nodeAt(event.target);
      // Only the primary button selects; the context menu must not change the filter.
      if (!node || event.button !== 0) {
        return;
      }
      if (node.children.length > 0) {
        this.toggle(node);
      } else {
        this.select(node);
      }
    });
    root.addEventListener('dblclick', (event) => {
      const node = this.nodeAt(event.target);
      if (node && node.children.length === 0) {
        this.handlers.open?.(node);
      }
    });
    root.addEventListener('keydown', (event) => {
      this.onKey(event);
    });
  }

  setNodes(nodes: TreeNode<T>[]): void {
    this.nodes = nodes;
    this.render();
  }

  /** Expand All / Collapse All */
  setAllCollapsed(collapsed: boolean): void {
    this.collapsed.clear();
    const visit = (node: TreeNode<T>): void => {
      if (node.children.length > 0) {
        this.collapsed.add(node.key);
        node.children.forEach(visit);
      }
    };
    if (collapsed) {
      this.nodes.forEach(visit);
    }
    this.render();
  }

  render(): void {
    this.visible = [];
    const rows: HTMLElement[] = [];
    const add = (node: TreeNode<T>, depth: number): void => {
      const isGroup = node.children.length > 0;
      const open = this.expandAll || !this.collapsed.has(node.key);
      rows.push(this.renderRow(node, depth, isGroup, open));
      this.visible.push(node);
      if (isGroup && open) {
        for (const child of node.children) {
          add(child, depth + 1);
        }
      }
    };
    for (const node of this.nodes) {
      add(node, 0);
    }
    if (rows.length === 0 && this.emptyText) {
      rows.push(element('div', 'empty', this.emptyText));
    }
    this.root.replaceChildren(...rows);
  }

  private renderRow(node: TreeNode<T>, depth: number, isGroup: boolean, open: boolean): HTMLElement {
    const row = element('div', 'row');
    row.dataset.key = node.key;
    row.style.paddingLeft = `${4 + depth * 16}px`;
    row.classList.toggle('selected', node.key === this.selectedKey);
    row.setAttribute('role', 'treeitem');
    if (node.context) {
      row.dataset.vscodeContext = JSON.stringify({ ...node.context, preventDefaultContextMenuItems: true });
    }
    row.append(isGroup ? codicon(open ? 'chevron-down' : 'chevron-right', 'twistie') : element('span', 'twistie'));
    if (node.icon) {
      row.append(codicon(node.icon, node.className));
    }
    row.append(element('span', `label ${node.className ?? ''}`, node.label));
    if (node.description) {
      row.append(element('span', 'description', node.description));
    }
    for (const badge of node.badges ?? []) {
      row.append(element('span', `badge ${badge.className}`, badge.text));
    }
    const extra = [node.description, ...(node.badges ?? []).map((badge) => badge.text)].filter(Boolean).join(' ');
    row.title = extra ? `${node.label} (${extra})` : node.label;
    return row;
  }

  private nodeAt(target: EventTarget | null): TreeNode<T> | undefined {
    const row = target instanceof Element ? target.closest<HTMLElement>('.row') : null;
    return this.visible.find((candidate) => candidate.key === row?.dataset.key);
  }

  private onKey(event: KeyboardEvent): void {
    const index = this.visible.findIndex((node) => node.key === this.selectedKey);
    const current = this.visible[index];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const target = this.visible[index + step] ?? (index < 0 ? this.visible[0] : undefined);
      if (target) {
        // Moving onto a group only moves the cursor; it does not filter.
        this.select(target, target.children.length > 0);
      }
    } else if (current && event.key === 'Enter') {
      event.preventDefault();
      if (current.children.length > 0) {
        this.toggle(current);
      } else {
        this.handlers.open?.(current);
      }
    } else if (current && current.children.length > 0 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      if (this.collapsed.has(current.key) !== (event.key === 'ArrowLeft')) {
        this.toggle(current);
      }
    }
  }

  private toggle(node: TreeNode<T>): void {
    if (!this.collapsed.delete(node.key)) {
      this.collapsed.add(node.key);
    }
    this.selectedKey = node.key;
    this.render();
  }

  private select(node: TreeNode<T>, silent = false): void {
    this.selectedKey = node.key;
    // Only the classes change: replacing the rows between the clicks of a double click would lose the dblclick,
    // since its target would no longer be a row.
    for (const row of this.root.querySelectorAll<HTMLElement>('.row')) {
      row.classList.toggle('selected', row.dataset.key === node.key);
    }
    this.root.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
    if (!silent) {
      this.handlers.select?.(node);
    }
  }
}
