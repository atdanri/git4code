/**
 * Layout of the commit graph: which lane a commit sits in and which lines cross its row.
 * Works incrementally, so that pages of the log can be appended.
 * This file must not import 'vscode', Node or DOM APIs: both sides compile it.
 */

export interface GraphEdge {
  /** Lane at the upper (for `up`) or lower (for `down`) border of the row. */
  lane: number;
  color: number;
}

export interface GraphPass {
  /** Lane at the upper border of the row. */
  from: number;
  /** Lane at the lower border of the row. */
  to: number;
  color: number;
}

export interface GraphRow {
  /** Lane of the commit's node. */
  lane: number;
  color: number;
  /** Lines from the upper border to the node (children of the commit). */
  up: GraphEdge[];
  /** Lines from the node to the lower border (parents of the commit). */
  down: GraphEdge[];
  /** Lines of other branches that pass the row. */
  pass: GraphPass[];
  /** Number of lanes the row occupies. */
  width: number;
}

interface Lane {
  /** The commit this lane leads to. */
  hash: string;
  color: number;
}

export interface GraphCommit {
  hash: string;
  parents: readonly string[];
}

export class GraphLayout {
  private lanes: Lane[] = [];
  private nextColor = 0;

  /** Rows for the next commits of the log. Commits must come in log order (children before parents). */
  append(commits: readonly GraphCommit[]): GraphRow[] {
    return commits.map((commit) => this.row(commit));
  }

  private row(commit: GraphCommit): GraphRow {
    const before = this.lanes;
    const found = before.findIndex((lane) => lane.hash === commit.hash);
    const lane = found < 0 ? before.length : found;
    const color = before[found]?.color ?? this.nextColor++;

    // Lanes of other branches stay; all lanes that led to this commit end in its node.
    const after: Lane[] = [];
    const up: GraphEdge[] = [];
    let insertAt = -1;
    for (const [index, entry] of before.entries()) {
      if (entry.hash === commit.hash) {
        up.push({ lane: index, color: entry.color });
        if (index === lane) {
          insertAt = after.length;
        }
      } else {
        after.push(entry);
      }
    }
    if (insertAt < 0) {
      insertAt = after.length;
    }

    // The first parent continues in the lane of the node, further parents open lanes right of it.
    // A parent that another branch already leads to gets a line into that lane instead.
    const parentLanes: Lane[] = [];
    let added = 0;
    for (const [index, parent] of commit.parents.entries()) {
      let target = after.find((entry) => entry.hash === parent);
      if (!target) {
        target = { hash: parent, color: index === 0 ? color : this.nextColor++ };
        after.splice(insertAt + added, 0, target);
        added++;
      }
      parentLanes.push(target);
    }

    const down = parentLanes.map((target, index) => ({
      lane: after.indexOf(target),
      // The line of a branch that ends in an existing lane keeps the color of the branch.
      color: index === 0 ? color : target.color,
    }));
    const pass: GraphPass[] = [];
    for (const [index, entry] of before.entries()) {
      if (entry.hash !== commit.hash) {
        pass.push({ from: index, to: after.indexOf(entry), color: entry.color });
      }
    }

    this.lanes = after;
    return { lane, color, up, down, pass, width: Math.max(before.length, after.length, lane + 1) };
  }
}
