import type { GraphRow } from '../../shared/logGraph';

/** Height of a row of the commit table; the graph is drawn for it. */
export const ROW_HEIGHT = 22;
/** Number of colors the branches of the graph cycle through (see log.css). */
export const GRAPH_COLORS = 6;

const LANE_WIDTH = 14;
const SVG = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const result = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) {
    result.setAttribute(name, String(value));
  }
  return result;
}

const laneX = (lane: number): number => lane * LANE_WIDTH + 10;
const colorClass = (color: number): string => `c${color % GRAPH_COLORS}`;

/** A line between two lanes, from the height y1 to y2 of the row. */
function edge(fromLane: number, y1: number, toLane: number, y2: number, color: number): SVGPathElement {
  const x1 = laneX(fromLane);
  const x2 = laneX(toLane);
  const middle = (y1 + y2) / 2;
  const d = x1 === x2 ? `M${x1},${y1}V${y2}` : `M${x1},${y1}C${x1},${middle} ${x2},${middle} ${x2},${y2}`;
  return svg('path', { d, class: colorClass(color) });
}

/** A short line with an arrow head in the middle of the row: a long line goes on out of sight (TerminalEdgePrintElement). */
function terminal(lane: number, direction: 'up' | 'down', color: number): SVGPathElement {
  const x = laneX(lane);
  const middle = ROW_HEIGHT / 2;
  const tip = direction === 'down' ? middle + 4 : middle - 4;
  const back = direction === 'down' ? tip - 4 : tip + 4;
  const line = direction === 'down' ? `M${x},0V${tip}` : `M${x},${ROW_HEIGHT}V${tip}`;
  return svg('path', { d: `${line}M${x - 3},${back}L${x},${tip}L${x + 3},${back}`, class: colorClass(color) });
}

/**
 * The graph row of a list that is not a graph (with filters that hide parts of the history):
 * all commits on one line, open to the rows above and below.
 */
export function linearGraphRow(hasAbove: boolean, hasBelow: boolean): GraphRow {
  return {
    lane: 0,
    color: 0,
    up: hasAbove ? [{ lane: 0, color: 0 }] : [],
    down: hasBelow ? [{ lane: 0, color: 0 }] : [],
    pass: [],
    width: 1,
  };
}

/** The graph of one row; the commit HEAD points to gets a ring around its node. */
/** `minWidth`: lanes the cell takes at least, so that the subjects of narrow rows line up. */
export function renderGraphCell(row: GraphRow, isHead: boolean, minWidth = 0): SVGSVGElement {
  const middle = ROW_HEIGHT / 2;
  const width = Math.max(row.width, minWidth);
  const cell = svg('svg', { class: 'graph', width: width * LANE_WIDTH + 8, height: ROW_HEIGHT });
  for (const line of row.pass) {
    if (line.arrow === 'down') {
      cell.append(terminal(line.from, 'down', line.color));
    } else if (line.arrow === 'up') {
      cell.append(terminal(line.to, 'up', line.color));
    } else {
      cell.append(edge(line.from, 0, line.to, ROW_HEIGHT, line.color));
    }
  }
  for (const line of row.up) {
    cell.append(edge(line.lane, 0, row.lane, middle, line.color));
  }
  for (const line of row.down) {
    cell.append(edge(row.lane, middle, line.lane, ROW_HEIGHT, line.color));
  }
  const node = { cx: laneX(row.lane), cy: middle, class: colorClass(row.color) };
  if (isHead) {
    cell.append(svg('circle', { ...node, r: 5, class: `${node.class} head-ring` }), svg('circle', { ...node, r: 2 }));
  } else {
    cell.append(svg('circle', { ...node, r: 3.5 }));
  }
  return cell;
}
