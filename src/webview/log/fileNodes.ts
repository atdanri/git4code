import { buildTree, type TreeNode as ChangeNode } from '../../shared/changeTree';
import type { CommitFile } from '../../shared/logProtocol';
import { fileCount } from '../../strings';
import type { TreeNode } from './treeView';

/** Number of files below a node. */
function countFiles(node: TreeNode<CommitFile>): number {
  return node.data ? 1 : node.children.reduce((sum, child) => sum + countFiles(child), 0);
}

/**
 * The changes of one or more commits as the changes browser of the original shows them (log details, push dialog):
 * grouped by directory below the repository root, with the number of files next to the root and every folder.
 */
export function fileNodes(files: readonly CommitFile[], root?: string): TreeNode<CommitFile>[] {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const convert = (node: ChangeNode): TreeNode<CommitFile> => {
    const file = node.item && byPath.get(node.item.path);
    return {
      key: node.key,
      label: node.label,
      icon: file ? 'file' : 'folder',
      className: file ? `kind-${file.status}` : undefined,
      description: file?.originalPath,
      data: file,
      children: node.children.map(convert),
    };
  };
  const items = files.map((file) => ({
    id: file.path,
    repo: '',
    path: file.path,
    originalPath: file.originalPath,
    kind: file.status,
  }));
  const nodes = buildTree(items, { groupByDirectory: true, keyPrefix: 'dir' }).map(convert);
  const describe = (node: TreeNode<CommitFile>): void => {
    if (!node.data) {
      node.description = fileCount(countFiles(node));
      node.children.forEach(describe);
    }
  };
  nodes.forEach(describe);
  if (root === undefined || files.length === 0) {
    return nodes;
  }
  const name =
    root
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? root;
  return [
    {
      key: 'root',
      label: name,
      icon: 'folder',
      // Like the original: the number of files and the path of the root relative to the project, here its name.
      description: `${fileCount(files.length)} ${name}`,
      children: nodes,
    },
  ];
}
