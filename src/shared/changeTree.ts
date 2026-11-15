import type { ChangeItem } from './commitProtocol';

export interface TreeNode {
  key: string;
  label: string;
  /** Grey text behind the label. */
  description?: string;
  /** Set for file nodes. */
  item?: ChangeItem;
  children: TreeNode[];
}

export interface TreeOptions {
  /** true: directory tree (single-child directory chains are merged), false: flat file list. */
  groupByDirectory: boolean;
  /** Display names per repository root. Set only if there is more than one repository. */
  repoNames?: ReadonlyMap<string, string>;
  /** Makes directory keys unique across several trees. */
  keyPrefix: string;
}

interface Directory {
  dirs: Map<string, Directory>;
  files: TreeNode[];
}

const byLabel = (a: TreeNode, b: TreeNode): number =>
  a.label.localeCompare(b.label) || (a.description ?? '').localeCompare(b.description ?? '');

export function buildTree(items: readonly ChangeItem[], options: TreeOptions): TreeNode[] {
  const displayPath = (item: ChangeItem): string =>
    (options.repoNames ? `${options.repoNames.get(item.repo) ?? item.repo}/` : '') + item.path;

  if (!options.groupByDirectory) {
    return items
      .map((item): TreeNode => {
        const full = displayPath(item);
        const slash = full.lastIndexOf('/');
        return {
          key: item.id,
          label: full.slice(slash + 1),
          description: slash > 0 ? full.slice(0, slash) : undefined,
          item,
          children: [],
        };
      })
      .sort(byLabel);
  }

  const root: Directory = { dirs: new Map(), files: [] };
  for (const item of items) {
    const segments = displayPath(item).split('/');
    const fileName = segments.pop() ?? item.path;
    let directory = root;
    for (const segment of segments) {
      let child = directory.dirs.get(segment);
      if (!child) {
        child = { dirs: new Map(), files: [] };
        directory.dirs.set(segment, child);
      }
      directory = child;
    }
    directory.files.push({ key: item.id, label: fileName, item, children: [] });
  }

  const toNodes = (directory: Directory, prefix: string): TreeNode[] => {
    const dirNodes = [...directory.dirs].map(([name, child]): TreeNode => {
      let label = name;
      let current = child;
      for (;;) {
        const only = current.files.length === 0 && current.dirs.size === 1 ? [...current.dirs][0] : undefined;
        if (!only) {
          break;
        }
        label += `/${only[0]}`;
        current = only[1];
      }
      const path = prefix + label;
      return { key: `${options.keyPrefix}:${path}`, label, children: toNodes(current, `${path}/`) };
    });
    return [...dirNodes.sort(byLabel), ...directory.files.sort(byLabel)];
  };
  return toNodes(root, '');
}

/** All file items below a node, in display order. */
export function leaves(node: TreeNode): ChangeItem[] {
  return node.item ? [node.item] : node.children.flatMap(leaves);
}
