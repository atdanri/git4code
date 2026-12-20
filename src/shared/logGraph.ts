/**
 * Layout of the commit graph: which lane a commit sits in and which lines cross its row.
 * Works incrementally, so that pages of the log can be appended.
 * This file must not import 'vscode', Node or DOM APIs: both sides compile it.
 */

export interface GraphEdge {
  /** Lane at the upper (for `up`) or lower (for `down`) border of the row. */
  lane: number;
  color: number;
  /** The line the edge belongs to (see GraphLayout.spans). */
  id?: number;
}

export interface GraphPass {
  /** Lane at the upper border of the row. */
  from: number;
  /** Lane at the lower border of the row. */
  to: number;
  color: number;
  id?: number;
  /**
   * The line is hidden in the next row ('down') or in the row before ('up'): it ends in an arrow in the middle of
   * this row (TerminalEdgePrintElement).
   */
  arrow?: 'up' | 'down';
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
  /** Lines at the upper and at the lower border of the row, by lane. */
  top?: number[];
  bottom?: number[];
}

/** Where a line of the graph touches commits: the rows of its children and the row of its parent. */
export interface LineSpan {
  /** Rows of the commits whose edges start the line or join it, in ascending order. */
  attachments: number[];
  /** Row of the commit the line leads to; undefined while that commit is not loaded. */
  end?: number;
}

interface Lane {
  /** The commit this lane leads to. */
  hash: string;
  color: number;
  id: number;
}

export interface GraphCommit {
  hash: string;
  parents: readonly string[];
}

export class GraphLayout {
  private lanes: Lane[] = [];
  private nextColor = 0;
  private nextId = 0;
  private rowIndex = 0;
  /** The lines of the graph by id. */
  readonly spans = new Map<number, LineSpan>();

  /** Rows for the next commits of the log. Commits must come in log order (children before parents). */
  append(commits: readonly GraphCommit[]): GraphRow[] {
    return commits.map((commit) => this.row(commit));
  }

  private row(commit: GraphCommit): GraphRow {
    const rowIndex = this.rowIndex++;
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
        up.push({ lane: index, color: entry.color, id: entry.id });
        const span = this.spans.get(entry.id);
        if (span) {
          span.end = rowIndex;
        }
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
        target = { hash: parent, color: index === 0 ? color : this.nextColor++, id: this.nextId++ };
        this.spans.set(target.id, { attachments: [rowIndex] });
        after.splice(insertAt + added, 0, target);
        added++;
      } else {
        this.spans.get(target.id)?.attachments.push(rowIndex);
      }
      parentLanes.push(target);
    }

    const down = parentLanes.map((target, index) => ({
      lane: after.indexOf(target),
      // The line of a branch that ends in an existing lane keeps the color of the branch.
      color: index === 0 ? color : target.color,
      id: target.id,
    }));
    const pass: GraphPass[] = [];
    for (const [index, entry] of before.entries()) {
      if (entry.hash !== commit.hash) {
        pass.push({ from: index, to: after.indexOf(entry), color: entry.color, id: entry.id });
      }
    }

    this.lanes = after;
    return {
      lane,
      color,
      up,
      down,
      pass,
      width: Math.max(before.length, after.length, lane + 1),
      top: before.map((entry) => entry.id),
      bottom: after.map((entry) => entry.id),
    };
  }
}

/** Lines over this many rows are shown only next to their commits (PrintElementGeneratorImpl.LONG_EDGE_SIZE). */
export const LONG_EDGE_SIZE = 30;
/** Rows of a long line shown next to each of its commits (LONG_EDGE_PART_SIZE). */
const LONG_EDGE_PART_SIZE = 1;

/**
 * Whether a line is drawn in a row (PrintElementGeneratorImpl.isEdgeVisibleInRow). Every child adds its own edge to
 * the line; the edge of the nearest child above the row is the shortest one that crosses it.
 */
export function isLineVisible(span: LineSpan | undefined, row: number): boolean {
  if (!span) {
    return true;
  }
  const end = span.end ?? Number.POSITIVE_INFINITY;
  let start: number | undefined;
  for (const attachment of span.attachments) {
    if (attachment === row) {
      return true;
    }
    if (attachment < row) {
      start = attachment;
    }
  }
  if (start === undefined || row >= end) {
    return true;
  }
  return end - start < LONG_EDGE_SIZE || Math.min(row - start, end - row) <= LONG_EDGE_PART_SIZE;
}

/**
 * The row as drawn: lines that are hidden in it leave no gap, and a line hidden in the next or previous row ends in
 * an arrow. A line takes a lane at a border if it is drawn in one of the two rows the border separates, so that
 * both rows agree on the lanes at it.
 */
export function visibleGraphRow(row: GraphRow, index: number, spans: ReadonlyMap<number, LineSpan>): GraphRow {
  const { top, bottom } = row;
  if (!top || !bottom) {
    return row;
  }
  const visible = (id: number | undefined, at: number): boolean => id === undefined || isLineVisible(spans.get(id), at);
  const ranks = (ids: number[], above: number): number[] => {
    let next = 0;
    return ids.map((id) => (visible(id, above) || visible(id, above + 1) ? next++ : -1));
  };
  const topRank = ranks(top, index - 1);
  const bottomRank = ranks(bottom, index);
  const drawnTop = topRank.filter((rank) => rank >= 0).length;
  const drawnBottom = bottomRank.filter((rank) => rank >= 0).length;
  const lane = topRank.slice(0, row.lane).filter((rank) => rank >= 0).length;
  const pass: GraphPass[] = [];
  for (const line of row.pass) {
    if (!visible(line.id, index)) {
      continue;
    }
    const from = topRank[line.from] ?? line.from;
    const to = bottomRank[line.to] ?? line.to;
    const arrow = !visible(line.id, index + 1) ? 'down' : !visible(line.id, index - 1) ? 'up' : undefined;
    pass.push({ ...line, from, to, ...(arrow ? { arrow } : {}) });
  }
  return {
    ...row,
    lane,
    up: row.up.map((edge) => ({ ...edge, lane: topRank[edge.lane] ?? edge.lane })),
    down: row.down.map((edge) => ({ ...edge, lane: bottomRank[edge.lane] ?? edge.lane })),
    pass,
    width: Math.max(drawnTop, drawnBottom, lane + 1),
  };
}

/** Rows the recommended width looks at, and the weight of the last row against the first. */
/** Rows that recommendedGraphWidth looks at. */
export const WIDTH_SAMPLE_SIZE = 20000;
const WIDTH_WEIGHT_K = 0.1;
/** Lanes up to which the text of all rows starts at the same place (GraphCommitCellUtil.MAX_GRAPH_WIDTH). */
export const MAX_ALIGNED_GRAPH_WIDTH = 6;

/**
 * The recommended width of the graph in lanes (PrintElementGeneratorImpl.calculateRecommendedWidth): a weighted
 * mean of the row widths, rows at the top counting more, plus their deviation. Rows narrower than this, up to
 * MAX_ALIGNED_GRAPH_WIDTH, get this width, so that the subjects start in one column.
 */
export function recommendedGraphWidth(rows: readonly GraphRow[]): number {
  const n = Math.min(WIDTH_SAMPLE_SIZE, rows.length);
  if (n <= 1) {
    return n;
  }
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < n; i++) {
    const width = rows[i]?.width ?? 0;
    const weight = (2 / (n * (WIDTH_WEIGHT_K + 1))) * (1 + ((WIDTH_WEIGHT_K - 1) * i) / (n - 1));
    sum += width * weight;
    sumSquares += width * width * weight;
  }
  return Math.round(sum + Math.sqrt(Math.max(0, sumSquares - sum * sum)));
}
